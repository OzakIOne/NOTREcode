OUGABOUGA

**SHOWCASE**

**A. Change what**

1. ⚠ Expanding Details runs "Check sign-in" by itself: it costs no tokens, so it should not need a click. The button stays as a small refresh.
2. ⚠ A tint does not say what is wrong. Write the problem instead: `2 accounts · 1 signed out`, or `1 spent until 14:20`. Show counts alone only when nothing is wrong.
3. ⚠ Put workers inside each CLI row. Details gets a per-machine line: machine, version, path, sign-in state. The row says `3 machines · 1 outdated`. Keep the machines block only for whether each machine is reachable.
4. ⚠ Warn when a profile runs on a CLI that is missing or signed out on the worker it targets. That is the dependency failure that actually hurts.
5. ⚠ The Update dialog also names what it affects: `3 profiles use this · 1 thread running`. The command alone does not tell you the cost.
6. ⚠ "Not installed" rows: list only CLIs that some profile or account references. Put the rest behind "Show all".
7. ⚠ Drop the "Harnesses" row in the profiles panel if the profile editor already shows the engine. It would be a duplicate.

**B. Drop from my round 1**

1. ⚠ My round-1 answer is not in this context, so I cannot quote it. If it included any of these, I drop them: a dedicated health column, a per-CLI uninstall, assigning profiles from this page, a separate workers page.

**C. Passive health**

1. Build it in the next slice, but start recording now. Each real turn logs CLI × account × machine, ok/error and time; that is cheap. The UI can wait: sign-in state already covers about 80% of "does it work". When it ships, add one line in Details (`last turn 12m ago · ok`), not a column.

**D. Score**

1. 7.5/10 now; about 8.5 with A2–A5. It loses points for three things: the tint says nothing, workers sit apart from their CLIs, and the Update dialog hides what it affects.

**FEEDBACK NEEDED**

1. Does the profile editor already show the engine? Your answer decides A7.
2. Can workers run auth-status checks remotely today? If not, A3's per-machine sign-in state turns into "last known".
