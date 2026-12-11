OUGABOUGA

**SHOWCASE**

**A. pair3 (desktop list)**

1. A (maocode) = 6. B (Toolbox) = 8.
2. B looks more polished, with clear installed and available groups and a visible `from → to` version. But it shows no dependents, so it does not meet this need.
3. A should fix:
   1. Every row shows the same "Update" button and no target version. Show `2.1.332 → x` like B does, and only on rows that are behind.
   2. Tighten the rows. "Cursor Agent" wraps its Nix pill onto a second line, and there is a dead gap above "6 CLIs can be updated now".
4. Ship A. It is the only side that shows accounts and profiles.

**B. pair4 (phone list)**

1. A (Toolbox) = 8. B (maocode) = 5.
2. B should fix:
   1. "Check for updates" and "Update all" are clipped against the search divider.
   2. The amber "2 accounts · 2 signed out · 2 profiles" text breaks across lines, and the version and Nix pill wrap. Put dependents on their own line and stack Details/Update or fold them into a menu.
3. Ship B. Only B covers the need.

**C. pair5 (desktop, details expanded)**

1. A (Toolbox) = 8. B (maocode) = 7.
2. B's expanded view meets the need: "Sign in" sits next to each signed-out account, and each profile chip links out.
3. B should fix:
   1. The Nix path paragraph is wordy. Cut it to one line, or put it behind a disclosure.
   2. The expanded row has no visual change. Indent it or give it a tinted background, and make "Details" read as a toggle (it should change to "Hide").
4. Ship B.

pair3: A=6 B=8
pair4: A=8 B=5
pair5: A=8 B=7
