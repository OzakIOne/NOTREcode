OUGABOUGA

**SHOWCASE**

**A — pair1 (desktop, choosing paying accounts)**

1. A=6: it covers the whole need (checkbox per account, order number, "Keep this order", "Then any other account"). But the dropdown at Models row 2 covers the "Likely next: deepseek…" line, which is the answer to "who serves next". The model ids are cut to "opencode-g…".
2. B=8: clean popover with a quota column (73%, 100%, 0% in red), "✓ In use" in the top-right detail and a clear segmented reasoning control. It has no account ordering, though.
3. A should fix:
   1. Show each account's quota % next to its name in the dropdown, like B's right column.
   2. Open the dropdown below the "Likely next" line, or repeat "next: Mathias" in the dropdown header, so the line stays visible.
4. Ship A, after those fixes. B doesn't meet the need.

**B — pair2 (phone)**

1. A=7: a cropped desktop popover with good hierarchy and the quota column, but it isn't phone-fitted.
2. B=6: fits the phone, but the trigger is cut to "…then a…", the name to "OpenCode Go Al…", and the up/down chevrons are cramped against "signed out 2".
3. B should fix:
   1. Put the account rows on full width with the order controls on a second line, or switch to drag handles.
   2. Add A's quota % and a "next" marker on the first eligible account.
4. Ship B.

**C — pair3 (desktop, installed CLIs)**

1. A=8 (Toolbox): tight rows with the version arrow "2025.3.1.1 → 2025.3.3" and the Update button inline at the right of each row.
2. B=6: the Claude Code card is a wall of text (path, a 5-line paragraph, a URL). The update state "manual / How to update" floats alone in the middle-right.
3. B should copy/fix:
   1. Use one row per CLI: name, version (old → new) and the Update button right-aligned on the title line.
   2. Collapse the path, the paragraph and the account/profile chips behind "Details". Keep the amber "2 accounts · 2 signed out · 2 profiles" summary.
4. Ship B, after fixes. A is the reference and doesn't show what depends on each tool.

**D — pair4 (phone)**

1. A=5: same problems as pair3 B, worse on a narrow screen. The account chips wrap one per line and the paragraph pushes OpenCode off the screen.
2. B=8.
3. A should fix: the same two fixes as pair3. Also put "Check for updates" and "Update all" on one compact row.
4. Ship A, after fixes.

pair1: A=6 B=8
pair2: A=7 B=6
pair3: A=8 B=6
pair4: A=5 B=8
