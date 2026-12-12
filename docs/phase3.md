# TabLens Phase 3: one-box popup and group details

**Status:** built in v0.3.0 (12 Dec 2026). Designs: `docs/design/mockups.html`, kept locally and not committed (screens A1 and B3 were picked).

## 1. Problem

By v0.2.2 every feature worked, but the popup had grown three tabs (Sort, Group tabs, Find in tabs) plus a Settings page. The most common jobs were buried:

- Adding the current tab to a group took 3 clicks (open the dropdown, pick, Add).
- Group and Find were two search boxes that often got the same words.
- A group's rules and colour lived in Settings, in a text box, away from the group itself.
- The "Minimum match" slider sat in the way of every search but was rarely moved.

Goal: nothing more than 3 clicks away, fewer screens, nothing lost.

## 2. Behaviour

### Home (screen A1)

What you see when you open TabLens:

1. **One search box** at the top: "Search tabs, or type a topic to group". The find options (Aa, whole word, .*) sit inside it.
2. **Add this tab to**: a chip for every group open in this window (with its tab count) and every remembered group that isn't open (dashed). One click adds the tab you're on. **+ New** focuses the search box. Right-click a chip to open its details. Hidden for pinned tabs and when there are no groups.
3. **Unsorted · N**: one row per loose tab, with the reason TabLens suggests a group. One click on the group button moves it there. **×** stops that suggestion. A tab with no suggestion gets a **Pick group** menu. **Sort all** accepts every suggestion.
4. A footer with the status line, **Undo** and the Settings button.

### Typing in the box (results)

The box searches both ways at once, in one list:

- Every tab about the words, ranked 0 to 100 and ticked, as Group tabs did.
- Under each tab, the places the exact text appears on the page, as Find in tabs did. Click one to jump there. Tabs that only have the text (for example in another window) come last, without a tick box.
- Tabs scoring under the minimum match sit below a **Weaker matches, not ticked** line, with **Tick all**.
- The dock at the bottom: group name, colour, **Copy links** and **Group N tabs**. **Enter** groups the ticked tabs; if none are ticked it jumps to the first text match.

### Group details (screen B3)

Opened by right-clicking a chip, or clicking a group in Settings:

- The group's label, tab count, and Chrome's 9 colours (click to recolour).
- **Rules** as chips. **×** removes one; the box after them adds one on Enter.
- **Tabs in this group** (when open): click to switch to it, **×** takes it out of the group.
- **N more tabs match · Add**, when TabLens suggests loose tabs for this group.
- **Forget group**.

### Settings

The four switches, the **Minimum match** slider (moved here from the search view), the list of remembered groups (each opens its details), Forget all, shortcuts and Clear saved page text.

## 3. Edge cases

- **The current tab is pinned:** the "Add this tab to" row is hidden, as before.
- **A suggestion to create a new group:** its button says "New: <name>" and moves every tab in that cluster together, since one tab alone isn't a group.
- **Unsorted is off:** the section is called "Not in a group" and offers **Turn on Unsorted**.
- **Suggestions are off:** loose tabs are still listed, each with **Pick group**.
- **A group that is open but not remembered** (no name, or 1 tab): its chip works, but it has no details page, since rules and colour belong to remembered groups.
- **Regex or whole-word on:** the ranked list still uses the words; only the text matches follow the options.
- **Alt+Shift+F:** opens the popup with the last search restored.

## 4. Open questions

- Should a new group's name be editable before it is created from a suggestion? v0.3.0 says no: rename it in Chrome's tab strip, and TabLens remembers the new name.
- Should the details page also work for open groups that aren't remembered yet?

## 5. Milestones

1. Background: return the loose tabs with suggestions, and tab counts and profile ids with the group list.
2. Popup: home, results, details, settings in one page, one status line with Undo.
3. Tests and docs, version 0.3.0.

## 6. What's built (v0.3.0)

Built as described above.

**Simplified**
- Renaming a suggested new group before creating it is gone (see open questions).
- Each result shows its score as a number, without the small bar.
- "Group these tabs" from Find merged into the one **Group N tabs** button. Grouped tabs take the colour picked in the dock, not yellow.

**Waits**
- Screens B1 (group cards), C1 and C2 (side panel) from the mockups.
- Dark-mode polish of the new chips and details page beyond the shared colour variables.

**Added in v0.3.1** (fixes from a review, see decisions X9 to X13)
- Undo shows only next to a move it can undo.
- Forget sticks while the group stays open, until you group under that name with TabLens again.
- Changing the minimum match or "Don't tick tabs already in a group" redraws the results at once.
- The text scan waits for a pause in typing and skips 1-letter queries; suggestions read page data once.
- Taking a tab out of a group in details can be undone.

**Added in v0.3.1:** Undo keeps the last 5 moves, and a Redo button walks them forward again (`Cmd/Ctrl+Z`, `Shift+Cmd/Ctrl+Z`). See decision X14.

**Added in v0.3.1:** a new icon, a lens inside a browser tab. See decision X15.

**Added in v0.3.2:**
- Automatic filing by rule, switched on per group in its details, only while the group is open; recent automatic moves are listed on Home with Undo, and 2 undos switch it off. See decision X16.
- A right-click menu on the TabLens icon: Sort Unsorted tabs, Undo, Redo. See decision X17.
