# TabLens Phase 2: Unsorted inbox and suggested groups

Status (8 Dec 2026): a simplified version was built in v0.2.0 and extended in v0.2.1 and v0.2.2. Sections 1 to 11 are the original design. **Section 12 lists what exists today and what doesn't.** "Phase 2" in `decisions.md` (P to U) gives the reason for every change from this design.
Builds on: v0.1.1 (page-text index, BM25F scorer, grouping with undo, Find across tabs).

---

## 1. The idea in one paragraph

Every tab you open that doesn't belong to a group lands in one group called **Unsorted**, so loose tabs stop piling up across the tab strip. TabLens watches the groups you make (with TabLens or by hand in Chrome) and remembers what each one was about. When tabs build up in Unsorted, TabLens suggests where they should go:

- back into a group you have open right now,
- into a group you made before, recreated with the same name and colour, or
- into a brand new group, for tabs that clearly belong together but match nothing you've made.

Everything stays static and on-device. No agent, no model downloads, no network. Suggestions come from simple statistics over things you already did.

---

## 2. Problems this solves

| Today | With Phase 2 |
|---|---|
| New tabs scatter between groups and pile up at the end of the strip | One predictable place for every loose tab |
| You rebuild the same groups every week ("Trip", "GST filing", "Course: EAG") | TabLens recognises them and offers to rebuild in one click |
| Grouping only happens when you remember to open TabLens | The extension prompts you with a count on its icon and ready-made suggestions |
| v1 grouping needs a keyword | Suggestions need no typing at all |

---

## 3. Feature A: the Unsorted group

### 3.1 Behaviour

- One **Unsorted** group per window, grey, kept at the right end of the tab strip.
- A tab is filed into Unsorted when it is new, not pinned, not in a group, and **has loaded a real page**. A blank New Tab page is not a real page.
- Tabs Chrome already places in a group stay there. Chrome adds a link opened from a grouped tab to that same group, and TabLens never overrides that.
- Tabs that open in the background (Ctrl+click) are filed straight away. The tab you're looking at is filed after it loads, so it doesn't jump around while you type in the address bar.
- Moving a tab out of Unsorted is permanent for that tab. If you drag a tab out of any group by hand, TabLens remembers you did that and never puts it back.

### 3.2 Why "after it loads" and not "on creation"

Filing on `tabs.onCreated` would move a blank tab before you've typed anything. The tab would jump to the right end of the strip while your cursor is in the address bar, which is disorienting. Waiting for the first real navigation (`tabs.onUpdated` with `status: complete` and a non-New-Tab URL) avoids that. It also means TabLens can read the page before deciding, so a tab that clearly matches an open group can skip Unsorted entirely (3.4).

### 3.3 Options (Settings)

| Setting | Default | Notes |
|---|---|---|
| Send new loose tabs to Unsorted | Off until the user turns it on in onboarding | It changes how Chrome behaves, so it must be opt-in |
| Name and colour of the inbox group | "Unsorted", grey | Some people will prefer "Inbox" or "Loose" |
| Keep Unsorted collapsed | Off | Collapsed hides clutter, but Chrome expands a group when one of its tabs becomes active, so the benefit is partial |
| Leave these sites alone | Empty list | e.g. mail, calendar, music players that live outside groups |
| Skip tabs that stay under N seconds | 10 s | Quick lookups shouldn't create clutter |

### 3.4 Fast path: file straight into an open group

If a newly loaded tab scores very high against a group that is **open right now** (see 4.3), TabLens can put it directly into that group instead of Unsorted.

- This is a separate setting, **off by default**, and only allowed for groups the user has marked "Auto-file" (5.3). Silent moves are where an extension starts fighting its user.
- A small, quiet notice on the icon badge confirms it, and Undo is one click away in the popup.

### 3.5 Edge cases to design for

- **The user ungroups or closes the Unsorted group.** Treat this as "not now": pause filing in that window until a new window opens or the user turns it back on. Don't recreate the group five seconds later.
- **Session restore with 40 tabs.** Don't file restored tabs at all. Chrome restores groups itself, and refiling would churn the whole strip. Only tabs created after startup count.
- **Multiple windows:** one Unsorted per window, no cross-window moves (same rule as v1, decision C9).
- **Tabs opened by other extensions or web apps** (OAuth popups, payment redirects) are short-lived. The "under N seconds" rule handles most; popup windows (`windowType: "popup"`) are ignored.
- **Picture-in-picture and app windows** are ignored.
- **Group limit:** Chrome has no hard cap, but Unsorted holding 60 tabs is a signal. Show the count and push suggestions harder, never file into a second Unsorted.

---

## 4. Feature B: suggested groups

### 4.1 What TabLens learns: group profiles

Every time a group exists long enough to mean something, TabLens keeps a **profile** of it. That means a group with 2+ tabs for 2+ minutes, or any group made through TabLens. Profiles are tiny summaries, not copies of your pages.

```js
// chrome.storage.local "profiles"
{
  id: "p_8f2c",
  name: "Trip",                 // last title the group had
  color: "purple",
  source: "tablens" | "chrome", // made with TabLens, or by hand in Chrome
  query: "flight|hotel|visa",   // only when made with TabLens
  createdAt, lastSeenAt,
  timesSeen: 3,                 // how many separate times a group like this existed
  domains: { "skyscanner.co.in": 4, "booking.com": 3, "makemytrip.com": 2 },
  pathHints: ["booking.com/hotel/in", "skyscanner.co.in/transport/flights"],
  terms: { "flight": 2.4, "goa": 2.1, "hotel": 1.9, "check": 0.8, ... },  // top 40 weighted terms
  accepted: 2, dismissed: 1,    // feedback on suggestions
  autoFile: false               // user-approved automatic filing (5.3)
}
```

**How a profile is built:**
- `domains`: which sites the group's tabs were on, and how often.
- `terms`: the words that make this group's tabs different from all other open tabs at the time (TF-IDF using the v1 index), top 40 kept. This is the same idea Firefox uses to name tab groups, applied to remembering them.
- `pathHints`: the longest shared URL beginnings, which catch "everything under github.com/acme/billing".

**When a profile is captured or updated.** Chrome tab groups have no "saved" event an extension can rely on, so TabLens watches the live group:
- `tabGroups.onCreated`: start tracking.
- `tabGroups.onUpdated`: rename or recolour updates the profile.
- tabs joining or leaving the group (`tabs.onUpdated` with `groupId`): refresh the domains and terms, debounced to once a minute.
- `tabGroups.onRemoved` (group closed or emptied): finalise and set `lastSeenAt`.

**Merging repeat groups:** a new group is merged into an old profile when the names match (case-insensitive) or when the two are very similar (term cosine ≥ 0.6 and shared domains ≥ 50%). Merging updates the weights as a running average, so "Trip" in March and "Trip" in December become one smarter profile, and `timesSeen` goes up.

**Forgetting:** profiles unused for 90 days fade (their weight decays) and are deleted at 180. The user can delete any profile, or all of them, in Settings.

### 4.2 Three kinds of suggestion

| Kind | When | Example wording |
|---|---|---|
| **Add to open group** | Unsorted tabs match a group that's open in this window | "2 tabs look like they belong in **Trip**" |
| **Bring back a group** | Unsorted tabs match a profile whose group isn't open | "You made **GST filing** last month. 3 tabs look like it." |
| **New group** | 2+ Unsorted tabs are very similar to each other but match no profile | "4 tabs about **kubernetes deployment**" |

The order is deliberate. Open groups first (cheapest action, most certain), then remembered groups, then new clusters (least certain).

### 4.3 Scoring (static, explainable)

For each Unsorted tab `t` and profile `p`:

```
score(t, p) = 0.55 × termSim(t, p)      // cosine between t's TF-IDF vector and p.terms
            + 0.30 × domainSim(t, p)    // share of p's tabs that were on t's site
            + 0.15 × pathSim(t, p)      // 1 if t's URL starts with one of p.pathHints
score × recency(p)                       // 1.0 if seen this week, fading to 0.6 at 90 days
score × feedback(p)                      // (1 + accepted) / (1 + accepted + dismissed), floor 0.5
```

- A tab is a **candidate** for `p` when the score is ≥ 0.45 (tunable) and `p` is its best match by a clear margin (≥ 0.1 over the runner-up). Otherwise it stays in Unsorted rather than being guessed.
- A suggestion needs **2+ candidate tabs**, or 1 tab when the group is open now.
- Every suggestion carries its **reasons** in plain words, e.g. "Same sites: booking.com, skyscanner. Shared words: flight, goa." This keeps the v1 principle: show why, never just a number.

**New-group clusters (no profile matched):**
- Group the leftover Unsorted tabs by similarity. Start each tab alone and merge the two closest while their cosine is ≥ 0.35, using the v1 term counts.
- Keep clusters of 2+ tabs.
- **Name**: the 1 to 2 most distinctive words in the cluster, or the shared site if they all come from one ("github.com"). The user can rename before creating.

Cost: 60 Unsorted tabs × 50 profiles is 3,000 sparse dot products on 40-term vectors, well under 10 ms. Clustering 60 tabs is about 1,800 pair comparisons. Both are fine on every change, debounced to every few seconds.

### 4.4 When suggestions appear

- **Icon badge:** the TabLens icon shows the number of Unsorted tabs (grey) and switches to the group colour of the top suggestion when one is ready. No pop-ups, no system notifications.
- **Popup:** a new first view, **Sort**, opens by default whenever there are suggestions (otherwise the last view, as today).
- **Never interrupt:** no toasts on the page, no auto-opened popup. The badge is the only nudge.

---

## 5. UX sketches

### 5.1 Popup: the new "Sort" view

The tab strip gains a third tab, **Sort**, first in line. It reuses the v0.1.1 style: Chrome greys, a live group-label preview, plain-word reasons.

```
┌───────────────────────────────────────────────────────────┐
│ ╭ Sort (7) ╮  Group tabs   Find in tabs                 ⋮ │
├───────────────────────────────────────────────────────────┤
│ 7 tabs in Unsorted                                         │
│                                                           │
│ [ Trip ]  is open. 2 tabs belong in it.                    │
│   ▢ Goa beach hotels | booking.com                         │
│   ▢ Return flights BOM to GOI | skyscanner                 │
│   Same sites as before: booking.com, skyscanner            │
│                                      [Not these] [Add 2]   │
│ ───────────────────────────────────────────────────────── │
│ [ GST filing ]  from 3 weeks ago. 3 tabs look like it.     │
│   ▢ GSTR-3B due dates | cleartax.in                        │
│   ▢ Input tax credit rules | gst.gov.in                    │
│   ▢ Invoice 2026-11.pdf | drive.google.com                 │
│   Shared words: gstr, invoice, credit                      │
│                                 [Not these] [Bring back]   │
│ ───────────────────────────────────────────────────────── │
│ [ kubernetes deployment ]  new. 2 tabs about this.         │
│   ...                                  [Rename] [Create]   │
├───────────────────────────────────────────────────────────┤
│ 2 tabs don't fit anywhere yet.              Sort all (3)   │
└───────────────────────────────────────────────────────────┘
```

- `[ Trip ]` is the same coloured label preview as v0.1.1, so each suggestion looks like the group it will make.
- Ticks are on by default. Untick any tab to leave it in Unsorted.
- **Sort all** accepts every suggestion at once. One Undo reverts the lot.
- **Not these** dismisses that suggestion for this set of tabs. It counts as negative feedback for the profile; it doesn't delete it.

### 5.2 Accepting a suggestion

- **Add N:** move the ticked tabs into the open group.
- **Bring back:** create the group with the profile's name and colour, place it where Unsorted is, and leave the rest of the strip alone.
- **Create:** new group from the cluster with the shown name, and start a new profile.
- Each accept: `accepted += 1`, `lastSeenAt = now`. Undo reverts the move and the feedback.

### 5.3 Auto-file: earning automation

After a profile has been accepted **3 times without a dismissal**, its suggestion gets one more line:

> You've sorted tabs into **Trip** 3 times. File matching tabs there automatically?  [Yes, automatically] [Keep asking]

- **Yes** sets `autoFile: true`. New tabs with a high score (≥ 0.65 and a clear margin) go straight into that group when it's open (3.4).
- If the group isn't open, auto-file never creates it silently. It still only suggests.
- Auto-filed tabs are listed in the Sort view under "Filed automatically" for 10 minutes with Undo.
- Any manual move of an auto-filed tab out of the group turns that into a dismissal. Two of those switch `autoFile` back off and tell the user why.

This replaces the "saved rules" item from the v1.1 roadmap. Users don't write rules; rules grow from what they already do, and only with a yes.

*Changed in v0.2.2:* auto-file isn't built yet. Users can write rules after all: the words typed to make a group become its rules, and they can be edited in Settings. A rule only makes a **suggestion**, never a silent move. See 12.3.

*Changed in v0.3.2:* auto-file is built, switched on per group in its details page and driven by rules (see phase3.md and decision X16).

### 5.4 Settings additions

- Send new loose tabs to Unsorted (on/off, name, colour, collapsed)
- Leave these sites alone (list)
- Suggestions: on/off, and "how sure before suggesting" (a 3-step slider: More suggestions, Balanced, Only obvious ones)
- **Remembered groups**: a list of profiles with name, colour, times used and last used, with Forget and Turn off auto-filing for each. Plus "Forget all remembered groups".

*Built by v0.2.2:* Unsorted on/off, suggestions on/off, and the remembered-groups list, where each group has Forget, a colour picker and a rules box. "Forget all" exists too. Not built: the inbox name/colour/collapsed options, the leave-alone list and the "how sure" slider.

---

## 6. Architecture changes (on top of v0.1.1)

```
background.js
├── inbox.js        NEW  files loaded loose tabs into Unsorted, respects opt-outs
├── profiles.js     NEW  watches tabGroups events, builds/merges/decays profiles
├── suggest.js      NEW  scores Unsorted tabs against profiles, clusters the rest
├── lib/bm25f.js         reused: term counts and IDF from the existing index
├── lib/store.js         reused: page index (IndexedDB)
└── popup: Sort view NEW, reuses group-label preview, rows, undo
```

| New API use | Purpose |
|---|---|
| `tabs.onCreated`, `tabs.onUpdated` (`status`, `url`, `groupId`) | detect loose tabs and when they've loaded; detect manual moves out of groups |
| `tabGroups.onCreated/onUpdated/onRemoved` | profile capture |
| `tabGroups.move` | keep Unsorted at the right end of the strip |
| `action.setBadgeText`, `action.setBadgeBackgroundColor` | count and suggestion nudge |
| `storage.local` | profiles (can grow past the 100 KB `storage.sync` limit) |
| `storage.session` | which tabs the user pulled out by hand, pending suggestions, auto-file undo list |

**Telling a user's move from TabLens's own:** TabLens records every move it makes in `storage.session` for 2 seconds. A `groupId` change that isn't on that list came from the user, and is treated as a signal: dragging out of Unsorted, out of an auto-filed group, or into a group by hand.

**State survives the worker sleeping:** as in v1, nothing important lives only in memory. Profiles go in `storage.local`, short-lived state in `storage.session`.

---

## 7. Privacy

- Profiles store **site names, URL beginnings and top-40 weighted words**, never page text or full URLs with query strings. They are small and readable.
- No profile is captured for incognito windows or for sites on the "leave alone" list.
- Everything stays local, as in v1. `storage.local`, not `storage.sync`, so remembered groups don't travel between devices unless a later phase adds that as an explicit option.
- Settings shows exactly what's remembered (5.4), and Forget means delete.

---

## 8. Risks and how the design answers them

| Risk | Answer |
|---|---|
| Tabs jumping around feels out of control | File only after load; never move the active tab while it's being typed in; Unsorted is opt-in; one-click Undo |
| Fighting the user (they move it, TabLens moves it back) | Manual moves are remembered and never reversed; repeated pull-outs turn auto-file off |
| Bad suggestions erode trust | Require a clear winning margin; show reasons; "Not these" lowers that profile's weight; 3-step "how sure" slider |
| Profiles bloat or go stale | 40-term cap, merge similar groups, decay at 90 days, delete at 180 |
| Overlap with Chrome's own Tab Organizer | Chrome's organizer suggests one group at a time from titles and URLs, and isn't available in every region. TabLens remembers *your* groups, reads page text, and works offline everywhere. |
| Chrome's saved tab groups | As far as we know, extensions can't read Chrome's saved-groups list directly. TabLens profiles are its own memory. Verify before building in case Chrome adds an API. |

---

## 9. Open questions to settle before building

1. **Unsorted on or off by default?** Proposed: off, with a one-screen onboarding that explains it and offers to turn it on.
2. **Should groups made by hand in Chrome create profiles, or only TabLens groups?** Proposed: both, since most groups are made by hand. Ask once in onboarding.
3. **Where does Unsorted sit?** The right end is predictable, but it's far from where new tabs open (next to the current tab). Test both.
4. **What counts as "the same group again"?** Name match plus similarity is proposed. A user who reuses "Work" for unrelated things will get a muddy profile. Maybe split a profile when its terms drift apart (cosine < 0.3 between old and new).
5. **Should suggestions include tabs outside Unsorted?** For example, an ungrouped tab when Unsorted is off, or a tab sitting in the wrong group. Proposed: only loose and Unsorted tabs in Phase 2. Re-sorting grouped tabs is Phase 3.
6. **How sure is "sure enough"?** The 0.45 / 0.65 thresholds are guesses. Plan a week of dogfooding with logging (local only) of accept and dismiss rates before fixing them.

---

## 10. Milestones (when this moves to building)

| Step | Scope | Done when |
|---|---|---|
| 2.1 | Unsorted inbox: opt-in, file after load, manual-move memory, badge count | A day of normal browsing with no tab moved against the user's will |
| 2.2 | Profile capture from TabLens and Chrome groups, merge, decay, Settings list | Profiles for 10 real groups look right when read by a person |
| 2.3 | Suggestions: add-to-open and bring-back, Sort view, reasons, Not these, Undo | ≥ 70% of suggestions accepted over a week of dogfooding |
| 2.4 | New-group clusters with names | Cluster names judged "fine without editing" ≥ 60% of the time |
| 2.5 | Auto-file offer and safeguards | No auto-filed tab pulled back out more than once a day |

**Tests to add:** unit tests for profile merging, decay, scoring margins and clustering on fixed fixtures. E2E tests for filing after load (not on creation), never refiling a tab pulled out by hand, and suggestion accept + Undo. Plus a session-restore test with 40 tabs where nothing moves.

---

## 11. What success looks like

- The tab strip has at most one place where loose tabs live.
- A group you've made before comes back in one click, with its name and colour.
- After two weeks, most sorting is "open TabLens, press Sort all, close".
- Nobody ever wonders why a tab moved: every move has a visible reason and an Undo.

---

## 12. What's built (v0.2.2)

### 12.1 Built as designed, simplified

| Design | What exists | Simplified how |
|---|---|---|
| Unsorted inbox (3) | Opt-in from Settings or the Sort view. A new tab is filed after its first real page loads. Popups, apps and session restore (first 20 s after start) are skipped. The icon badge shows how many tabs are waiting. | A tab is considered once, when it first loads, so one pulled out by hand is never refiled. This replaces the "2-second list of TabLens's own moves" in 6. |
| Remembered groups (4.1) | Any titled group with 2+ web tabs, from TabLens or made by hand, is summarised 3 s after it changes. It keeps the top 40 words and top 15 sites. Kept for 180 days, at most 100. | Merged by same name only. No `pathHints`. Recency fades the score from 1.0 to 0.6 over 90 days instead of decaying the stored weights. |
| Three kinds of suggestion (4.2) | Add to an open group, Bring back a remembered one, or Create a new group from similar loose tabs. Each comes with reasons in plain words. | |
| Scoring (4.3) | `(0.65 × words + 0.35 × same site) × recency × feedback`. A tab needs at least 0.40 and a 0.08 lead over the runner-up. New groups form from tabs with cosine ≥ 0.30. | No path score. Thresholds are constants in `src/lib/suggest.js`. |
| Sort view (5.1, 5.2) | Ticks per tab, Not these, Add / Bring back / Create, Sort all, one Undo for everything. | |
| Architecture (6) | Everything is in `src/background.js`, plus the pure, unit-tested `src/lib/suggest.js`. | No separate `inbox.js` or `profiles.js`. |

### 12.2 Added in v0.2.1 (not in the original design)

- **Add this tab to a group:** a row at the top of Group tabs lists every group open in the window and every remembered group. Adding to a remembered group brings it back with its name and colour.
- **Recolour a remembered group** in Settings. Any open group with that name changes colour too.

### 12.3 Rules (added in v0.2.2)

- The words typed in Group tabs to make a group are saved on it as a rule, for example `flight|hotel -jobs`. Each group keeps up to 10 rules.
- Rules can be edited in Settings, one per line. This also gives rules to groups made by hand in Chrome.
- A loose tab follows a rule when every part matches, with at least one hit in the title, address, description or headings, or 3+ mentions in the page text.
- A rule match beats the similarity score, and 1 tab is enough to suggest bringing a group back. The suggestion says "Matches your rule …".
- Quoted phrases can be alternatives: `"amazon prime"|netflix|youtube` means any one of the three. A space still means AND.

### 12.4 Not built yet

| From this design | Why it waits |
|---|---|
| Auto-file (5.3) and the fast path into open groups (3.4) | Both move tabs without asking. Rules and accept/dismiss counts should prove themselves first. |
| Leave these sites alone, skip tabs open under N s, pause Unsorted when ungrouped | Not needed to test the idea. |
| Inbox name, colour and collapsed options in the UI | `inboxName` exists in settings. |
| Merging differently named groups by similarity, splitting drifting profiles (9.4) | Same-name merging covers the common case. |
| "How sure" slider, badge in the suggestion's colour | Fixed thresholds and a plain count for now. |
| Suggestions for tabs already in a group (9.5) | Still Phase 3. |

### 12.5 Milestones (10)

- **Done:** 2.1 inbox, 2.2 profiles, 2.3 suggestions, 2.4 new-group clusters. Rules were added on top.
- **Not started:** 2.5 auto-file.
- **Tests:** unit tests in `tests/suggest.test.js` and end-to-end tests in `tests/e2e/phase2.js` cover the test list in 10. The exception is the 40-tab session-restore test, which is still to add.


*Changed in v0.3.0:* the Sort view, the Group tabs view and the Settings rules box were replaced by Home, one search list and a group details page. The behaviour above is unchanged; see [phase3.md](phase3.md).
