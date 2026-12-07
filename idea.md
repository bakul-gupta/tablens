# TabLens: Context-Aware Tab Grouper + Find Across All Tabs for Chrome

> Type a keyword. See every tab that is *about* it (not just the ones with it in the URL). Group them in one click.
> Or press one shortcut and **find any word across every open tab**, jump straight to the match, highlighted.
> 100% static, on-device, no AI agent, no server, no API key.

**Two features, one engine:** both run on the same local page-text index. Grouping answers *"which tabs are about X?"*; Find answers *"where exactly did I see X?"*.

---

## 1. Problem

People who research, study or work in the browser end up with 20–100+ open tabs spanning several tasks at once (a course assignment, a bug, a trip, shopping). Chrome's tab groups help, but:

- Building groups by hand is slow and boring.
- Existing auto-groupers match only the **URL or tab title**. A Medium article, a YouTube video and a StackOverflow answer about "React hooks" share nothing in their URLs, so rule-based tools miss them.
- Tools that *do* read page content send it to a cloud LLM (privacy concern, needs an API key, costs money).
- Chrome's built-in Tab Organizer is region-locked, needs sign-in and sync, sends data to Google, and suggests one group at a time; you can't steer it with your own keyword.
- **Ctrl+F only searches one tab.** Chrome's tab search (`Ctrl/Cmd+Shift+A`) only matches titles and URLs. To find "that tab that mentioned useEffect cleanup", you have to open tabs one by one and press Ctrl+F in each.

## 2. Existing landscape (researched Dec 2026)

| Category | Examples | What they match on | Gap |
|---|---|---|---|
| Keyword / URL rules | Smart Tab Groups, Tabomatic, Auto Tab Groups, Tab Grouper | URL, sometimes title | No page content |
| Regex rules | Tabby Sitter, Tab Group Helper, Advance Tab Groups | URL / title regex | Power-user only, no content |
| Multi-criteria rules | ArkGroups | Domain + URL + title | No content, no preview |
| Local clustering | TabIt (TF-IDF + Leiden), Smart Tab Manager (title n-grams) | Titles | Unsupervised: you can't say "group *this* topic" |
| Cloud AI | TabsAI (Groq), Smart Tab Groups AI mode (Anthropic key) | Title + page text | Sends data off-device, needs key |
| Built-in | Chrome Tab Organizer, Firefox AI tab groups | Title + URL | Not steerable by keyword, Chrome's is US-only |

**The opening:** a keyword-driven grouper that scores **page content** locally, shows *why* each tab matched, and lets the user confirm before grouping.

## 3. Goals and non-goals

### Goals
1. Group tabs by a user-typed keyword or query, using URL, title, metadata **and visible page text**.
2. Show a live, scored, explainable preview before anything moves.
3. Work fully offline; no data leaves the browser.
4. Never wreck groups the user built by hand.
5. Fast: preview updates in < 100 ms for 100 tabs.
6. Find any text across all open tabs (titles, URLs and page content), show where it appears, and jump to the exact match on the page.

### Non-goals (v1)
- No LLM, embeddings model or agent.
- No cloud sync of page text (only rules/settings may sync via `chrome.storage.sync`).
- No Firefox/Safari port in v1 (Edge/Brave come free since they're Chromium).

## 4. Core features (MVP)

### 4.1 Keyword search → preview → group
1. User opens the popup (or presses `Ctrl/Cmd+Shift+G`).
2. Types a query, e.g. `react hooks`.
3. Popup lists matching tabs, sorted by score, each with:
   - favicon, title, domain
   - score bar
   - "why" chips: `title ×1`, `heading ×2`, `body ×14`, `url`
   - a checkbox (pre-ticked above the threshold)
4. A threshold slider controls how strict matching is.
5. **Group** button creates (or adds to) a Chrome tab group named after the query, with a chosen color.

### 4.2 Query syntax (simple, no AI)
| Syntax | Meaning | Example |
|---|---|---|
| `a b` | both terms (AND, scored) | `react hooks` |
| `a\|b` | either term | `flight\|hotel\|airbnb` |
| `-a` | exclude tabs containing term | `python -jobs` |
| `"a b"` | exact phrase | `"machine learning"` |
| `site:x` | domain filter | `site:github.com auth` |

### 4.3 Smart matching without AI
- **Stemming** (Porter stemmer, ~3 KB): `classify` matches `classification`, `classified`.
- **Synonym list** the user can edit: `ml = machine learning`, `js = javascript`.
- **Fuzzy match** (Levenshtein ≤ 1 for words ≥ 5 letters) to forgive typos.
- **Stopword removal** so "the", "and" don't count.

### 4.4 Saved rules (persistent groups)
- Any query can be saved as a rule: `{ name, query, color, auto: true/false }`.
- With `auto` on, newly loaded tabs are scored against saved rules and dropped into the best matching group if over the threshold.
- Import/export rules as JSON.

### 4.5 Find across all open tabs (Ctrl+F for every tab)

A second tab in the popup (and its own shortcut) that searches the **text of every open tab** at once.

#### What the user sees
1. Press `Alt+Shift+F` (user can change it at `chrome://extensions/shortcuts`) or open the popup's **Find** tab.
2. Type a word or phrase, e.g. `useEffect cleanup`.
3. Results appear as you type (debounced 150 ms), grouped **by tab**:

```
🔎 useEffect cleanup                          23 matches in 6 tabs   [Aa] [ab|] [.*]
───────────────────────────────────────────────────────────────────────────────
⚛  Using the Effect Hook – React docs                       react.dev     9 matches
   …return a **cleanup** function from your **useEffect** to unsubscribe…
   …the **cleanup** runs before the component unmounts and before…
   + 7 more
🟧 How to clean up useEffect? – Stack Overflow       stackoverflow.com    6 matches
   …you forgot the **cleanup** in **useEffect**, so the listener leaks…
💤 Memory leaks in React (sleeping tab · cached 2h ago)   medium.com   3 matches
───────────────────────────────────────────────────────────────────────────────
[ Group these 6 tabs ]   [ Copy list as Markdown ]
```

4. Click a snippet → Chrome switches to that tab (and window), scrolls to **that exact match** and highlights it.
5. On the page, a small floating bar shows `3 / 9  ▲ ▼  ⏭ next tab  ✕`, so the user can step through matches in this tab and then jump to the next tab's matches without going back to the popup.
6. `Enter` = next match across all tabs, `Shift+Enter` = previous, `Esc` = clear highlights.

#### Search options (toggles next to the box)
| Toggle | Meaning |
|---|---|
| `Aa` | case-sensitive |
| `ab\|` | whole word only |
| `.*` | regular expression |
| scope | this window / all windows |
| fields | page text, title, URL (all on by default) |

By default Find is **literal** (like Ctrl+F): no stemming or synonyms, so `cleanup` doesn't match `clean`. A "smart" toggle reuses the grouping matcher (stems, synonyms, fuzzy) for looser searches.

#### Where results come from
| Tab state | How it's searched | Shown as |
|---|---|---|
| Loaded, normal page | **Live:** a content script scans the current DOM text, so results match what's on screen right now | normal |
| Sleeping (discarded) | Cached text from IndexedDB | 💤 "cached N min ago"; clicking reloads the tab, then highlights |
| Never loaded since restore | Title + URL only | "partial: title/URL only" |
| `chrome://`, Web Store, built-in PDF viewer | Title + URL only | "can't read page" |

Live scanning matters for single-page apps (Gmail, YouTube comments, docs sites) where text changes without a reload, so a cache would be stale.

#### Ranking results
- Tabs ordered by match count, with a boost for matches in the title/headings and for the **current window** and **recently used** tabs (`tab.lastAccessed`).
- Up to 3 snippets per tab are shown inline (±60 characters of context), the rest behind "+ N more".
- Cap: 50 matches per tab, 500 total, so huge pages can't freeze the popup.

#### Highlighting on the page
- Use the **CSS Custom Highlight API** (`CSS.highlights` + `Range` objects), which highlights text without editing the page's HTML, so it can't break site scripts or layouts. Fallback: wrap matches in `<mark>` elements and remove them on clear.
- Matching walks text nodes with a `TreeWalker` (skipping `script`, `style`, `noscript` and hidden elements), so matches that span inline tags like `<b>use</b>Effect` are still found.
- The active match gets a stronger colour and is scrolled to with `scrollIntoView({block: "center"})`.
- Highlights clear on `Esc`, on a new search, or when the floating bar is closed.

#### Hand-offs to the rest of TabLens
- **Group these tabs:** turns the Find results into a tab group named after the query (same flow as 4.1, same undo).
- **Copy as Markdown:** a list of `[title](url)` links plus the first snippet of each, for notes.
- **Close all except matches:** optional, asks for confirmation first.
- Recent searches (last 10) are kept locally for quick re-use.

#### Why this is worth building into the same extension
The grouper already extracts and stores page text for every tab, so Find adds a query box, a scanner and a highlighter on top of the same index, not a second system. Find is also the feature people use many times a day, which keeps TabLens useful even when they aren't grouping.

## 5. Scoring algorithm

Each tab is turned into a document with weighted **fields**:

| Field | Source | Weight |
|---|---|---|
| Title | `tab.title` | 5.0 |
| URL tokens | hostname + path split on `/ - _ .` and camelCase | 3.0 |
| Meta | `<meta name=description>`, `og:title`, `og:description`, keywords | 3.0 |
| Headings | `h1`, `h2`, `h3` text | 2.5 |
| Body | visible text (`document.body.innerText`, capped at ~20 KB) | 1.0 |

**Per-term score** uses BM25F (field-weighted BM25):

```
score(tab, q) = Σ_terms  IDF(t) × ( tf_w(t) × (k1 + 1) ) / ( tf_w(t) + k1 × (1 − b + b × len/avgLen) )

tf_w(t) = Σ_fields  weight_f × tf_f(t)
IDF(t)  = ln( 1 + (N − n_t + 0.5) / (n_t + 0.5) )     // N = open tabs, n_t = tabs containing t
k1 = 1.2, b = 0.75
```

Then:
- AND queries: a tab must contain every term (after stemming/synonyms) or it gets a 0.5× penalty per missing term.
- Excluded terms → score 0.
- Normalize to 0–100 against the top result so the threshold slider is intuitive.
- Bonus +10% if the tab's `openerTabId` chain leads to a tab that already scored high (research trail signal).

Why BM25 and not plain keyword counting: IDF stops common words across all your tabs (e.g. "docs") from dominating, and length normalisation stops long pages from winning just by being long.

## 6. User flows

### Flow A: One-off grouping
`Ctrl+Shift+G` → type `thesis` → review list → untick 1 wrong tab → **Group** → done.

### Flow B: Set and forget
Type `flight|hotel|visa` → **Save as rule** "Trip ✈️", purple, auto on → every new travel tab drops into "Trip".

### Flow C: Find across all tabs
`Alt+Shift+F` → type `useEffect cleanup` → 23 matches in 6 tabs → click a snippet → Chrome opens that tab, scrolls to the sentence and highlights it → `Enter` steps to the next match, then into the next tab → optionally **Group these 6 tabs**.

### Flow D: Omnibox (v1.1)
Type `tg react` in the address bar → groups instantly with default threshold.

## 7. Architecture (Manifest V3)

```
┌────────────── Popup / Side panel (HTML + JS) ──────────────┐
│ Group tab: query · scored preview · threshold · rules        │
│ Find tab:  query · per-tab matches + snippets · toggles      │
└───────────────▲───────────────────────────┬─────────────────┘
                │ chrome.runtime messages    │
┌───────────────┴──── Service worker (background.js) ─────────┐
│ tab events · index manager · scorer · tabGroups API calls    │
│ find coordinator: fan-out to tabs, merge + rank results      │
│ (stateless: everything persisted to IndexedDB/storage)       │
└───────▲──────────────────────────────┬──────────────────────┘
        │ extracted page data           │ chrome.scripting.executeScript
┌───────┴──────── Content extractor (content.js) ─────────────┐
│ title · meta · og · h1–h3 · innerText (capped) · lang         │
└──────────────────────────────────────────────────────────────┘
┌──────── Find scanner + highlighter (content/find.js) ────────┐
│ live text scan · match offsets + snippets · CSS highlights    │
│ floating "3 / 9 ▲ ▼ next tab" bar · clears on Esc             │
└──────────────────────────────────────────────────────────────┘
Storage: IndexedDB (page text index, keyed by URL + hash)
         chrome.storage.sync (rules, settings, synonyms)
```

### Key Chrome APIs
- `chrome.tabs`: list tabs, `onUpdated` (status `complete`), `onRemoved`, `openerTabId`
- `chrome.tabGroups` + `chrome.tabs.group()`: create / update groups
- `chrome.scripting.executeScript`: run the extractor on demand
- `chrome.storage.sync` / `local`, IndexedDB: persistence
- `chrome.commands`: keyboard shortcut
- `chrome.omnibox`: `tg` keyword (v1.1)
- `chrome.sidePanel`: optional persistent UI (v1.1)

### Find message flow
1. Popup sends `{type: "find", query, options}` to the service worker.
2. Worker lists tabs in scope; for each **loaded** tab it injects `content/find.js` (if not already present) and asks it to scan, max 6 tabs in parallel.
3. For sleeping or unreadable tabs it searches the cached text in IndexedDB instead, or title + URL only.
4. Each tab returns `{tabId, count, snippets[], partial}`; the worker streams results back to the popup as they arrive, so the first tabs show up in ~50 ms instead of waiting for the slowest page.
5. On click: `chrome.windows.update(focused)` → `chrome.tabs.update(active)` → message the tab `{type: "reveal", matchIndex}` → highlight + scroll + floating bar.
6. A new keystroke cancels the previous search (each search has an id; stale replies are dropped).

### Indexing strategy
- On `tabs.onUpdated` with `status === "complete"` → extract → tokenize → store.
- Cache by URL; re-extract only if the URL changes or the cache is > 1 hour old.
- **Sleeping (discarded) tabs** can't run scripts → use cached content if present, else fall back to title + URL only, and mark the result "partial".
- Restricted pages (`chrome://`, Chrome Web Store, PDF viewer) → title + URL only.
- Debounce indexing during bulk session restores (queue, max 4 concurrent extractions).

## 8. Data model

```js
// IndexedDB store "pages"
{
  url: "https://...",            // key
  tabId: 123,                    // last known
  fetchedAt: 1733500000000,
  lang: "en",
  fields: {
    title:    ["react", "hook", ...],   // stemmed tokens
    url:      [...],
    meta:     [...],
    headings: [...],
    body:     [...]
  },
  tf: { "react": { title:1, body:14, ... }, ... },
  length: 1830,
  snippetText: "first 20 KB of raw text for search snippets"
}

// chrome.storage.local "findHistory" (last 10 queries + options)
[{ q: "useEffect cleanup", caseSensitive: false, wholeWord: false, regex: false, at: 1733500000000 }]

// Find result returned by content/find.js (not stored)
{ tabId: 42, count: 9, partial: false, source: "live" /* | "cache" | "title-url" */,
  snippets: [{ index: 0, before: "…return a ", match: "cleanup", after: " function from…" }] }

// chrome.storage.sync "rules"
[{ id, name: "Trip ✈️", query: "flight|hotel|visa", color: "purple",
   auto: true, threshold: 40, createdAt }]

// chrome.storage.sync "settings"
{ defaultThreshold: 35, skipPinned: true, respectManualGroups: true,
  synonyms: { "ml": ["machine learning"], "js": ["javascript"] },
  bodyCharLimit: 20000 }
```

## 9. Safety rules for groups
- **Never** move pinned tabs (setting, default on).
- **Never** pull a tab out of a group the user created by hand unless they explicitly tick it.
- "Group" adds to an existing group with the same name in that window instead of making a duplicate.
- **Undo** button for 10 seconds after every grouping (restore the previous `groupId` of each tab).
- Work per window by default; option to gather matches from all windows.

## 10. Permissions and privacy

| Permission | Why |
|---|---|
| `tabs` | read titles/URLs, listen for tab changes |
| `tabGroups` | create and edit groups |
| `scripting` | run the content extractor |
| `storage` | rules, settings |
| `host_permissions: <all_urls>` | needed to read page content on any site |

- Optional mode: request host access **on demand** (`optional_host_permissions`) so users can start with URL+title only and opt into content reading. This reduces install friction and Web Store review risk.
- Privacy promise: no network requests at all; page text stays in local IndexedDB; "Clear index" button; auto-purge entries for closed tabs after 7 days.
- Skip indexing on incognito by default, and on a user-editable blocklist (banking, email, health sites).

## 11. Tech stack
- Vanilla JS (or TypeScript + Vite). No framework needed for the popup.
- Tiny libs: Porter stemmer, stopword list (inline JSON); no ML deps.
- `idb` wrapper (~1 KB) for IndexedDB, or plain IndexedDB.
- Styling: plain CSS with light/dark via `prefers-color-scheme`.

## 12. Folder structure

```
tablens/
├── manifest.json
├── background.js          # service worker: events, indexing queue, grouping
├── content/extract.js     # page extractor (injected on demand)
├── content/find.js        # live scanner, CSS highlights, floating match bar
├── lib/
│   ├── tokenize.js        # split, lowercase, camelCase, stopwords
│   ├── stem.js            # Porter stemmer
│   ├── query.js           # parse AND / OR / -exclude / "phrase" / site:
│   ├── bm25f.js           # scoring
│   ├── find.js            # literal / regex / whole-word matcher + snippet builder (shared by live + cached search)
│   └── store.js           # IndexedDB + chrome.storage helpers
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js           # Group tab · Find tab · Rules tab
├── options/options.html   # synonyms, blocklist, thresholds, import/export
└── icons/
```

## 13. Roadmap

### v1.0: MVP (target: 1–2 weeks)
- [ ] Manifest V3 skeleton, popup, keyboard shortcut
- [ ] Content extractor + IndexedDB cache
- [ ] Tokenizer, stemmer, stopwords
- [ ] BM25F scorer with field weights
- [ ] Live preview with "why" chips + threshold slider
- [ ] Group / add-to-group / undo
- [ ] Pinned and manual-group protection
- [ ] **Find across all tabs:** popup Find tab + shortcut, live scan of loaded tabs, cached search for sleeping tabs, per-tab snippets
- [ ] Click-to-reveal: switch tab, scroll to match, CSS highlight, floating `n / N ▲ ▼ next tab` bar
- [ ] Find options: case-sensitive, whole word, regex, this window / all windows

### v1.1
- [ ] Query syntax: OR, exclude, phrase, `site:`
- [ ] Saved rules + auto-grouping on new tabs
- [ ] Synonym editor, import/export JSON
- [ ] Find → "Group these tabs" and "Copy as Markdown"; recent searches
- [ ] Omnibox `tg <query>`

### v1.2
- [ ] Duplicate / near-duplicate tab finder (normalized URL + text shingle similarity)
- [ ] "Suggest keywords": show top distinctive terms across ungrouped tabs (TF-IDF) as clickable chips, to help users who don't know what to type
- [ ] Opener-trail grouping ("group everything I opened from this tab")
- [ ] Side panel UI

### v2 (still static)
- [ ] Workspaces: save a group + its rule, close it, restore later
- [ ] Stale tab archiver: close tabs untouched for N days into a searchable archive
- [ ] Export group as Markdown (links + descriptions) for notes
- [ ] Focus mode: collapse every group except the current one
- [ ] Optional: Chrome's on-device built-in AI for group naming, if available (still local, still no agent)

## 14. Edge cases to test
- 100+ tabs, session restore of 50 tabs at once
- Discarded / frozen tabs, tabs still loading
- `chrome://`, Web Store, PDFs, `file://` pages
- SPAs where content changes without a full reload (YouTube, Gmail): re-extract on URL change via `tabs.onUpdated`
- Non-English pages (tokenizer should not break on Unicode; stemming only applied for English)
- Very long pages (cap text), pages with almost no text (image galleries)
- Same tab matching two saved rules → highest score wins, ties → most specific rule (more terms)
- Multiple windows
- Find: invalid regex (show inline error, don't crash), regex that matches empty strings, 1-character queries (wait for 2+ characters unless regex is on)
- Find: matches split across inline tags, text inside iframes (same-origin only; cross-origin frames reported as "not searched"), shadow DOM, `contenteditable` editors
- Find: page changes while highlighted (SPA navigation) → drop stale ranges, re-scan on next Enter
- Find: user closes or navigates the tab between search and click → show "tab changed, search again"
- Find: very large pages (≥ 2 MB of text) stop at the 50-match cap and show "50+"

## 15. Success criteria
- Groups 50 mixed tabs on a topic with ≥ 90% precision at the default threshold (manual check against a hand-labelled set).
- Preview updates in < 100 ms for 100 indexed tabs.
- Indexing a page takes < 50 ms of main-thread time in the content script.
- Zero network requests (verify in DevTools → Network for the extension).
- A new user goes from install to first group in under 30 seconds.
- Find: first results visible in < 150 ms and all results in < 1 s for 100 open tabs; every match Chrome's own Ctrl+F finds on a loaded page is also found by TabLens (spot-check on 20 pages).
- Find: clicking a snippet lands on and highlights the right match ≥ 95% of the time.

## 16. Why this is useful daily
- Students: "group everything for assignment 2" across PDFs, videos, docs and forum threads.
- Developers: pull every tab about one bug (GitHub issue, StackOverflow, docs, blog post) into one group.
- Shoppers / travellers: compare products or bookings across many sites in one cluster.
- Anyone: find "that tab that mentioned X" without opening 40 tabs, then jump to the exact sentence.

## 17. References
- Chrome Tab Organizer help: https://support.google.com/chrome/answer/14519765
- Firefox local AI tab groups (design write-up): https://blog.mozilla.org/en/firefox/ai-tab-groups/
- Similar extensions reviewed: Smart Tab Groups, Tab Grouper, Tabomatic, Tabby Sitter, ArkGroups, TabIt, TabsAI, Auto Tab Groups (Chrome Web Store / Firefox Add-ons)
- CSS Custom Highlight API (MDN): https://developer.mozilla.org/en-US/docs/Web/API/CSS_Custom_Highlight_API
- Chrome extension APIs: `chrome.tabs`, `chrome.tabGroups`, `chrome.scripting`, `chrome.storage`, `chrome.commands`, `chrome.omnibox`, `chrome.sidePanel` (developer.chrome.com/docs/extensions/reference)
