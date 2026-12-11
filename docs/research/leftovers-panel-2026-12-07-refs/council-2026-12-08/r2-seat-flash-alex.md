| axis    |   A |   B |
| ------- | --: | --: |
| layout  | 7.5 | 8.0 |
| density | 8.5 | 7.0 |
| type    | 7.0 | 8.0 |
| states  | 6.5 | 8.0 |
| polish  | 7.0 | 7.5 |
| phone   | 7.0 | 7.5 |
| overall | 7.0 | 7.5 |

**A should copy from B**

1. Action hierarchy: use real bordered buttons for Land / Save / Remove, with red destructive treatment and ellipses; A’s plain-text actions are too easy to miss.
2. Make “Safe to remove” a stronger section contract: B pairs it with “Select all” and a red bottom bulk “Remove all 2 • 2.2 GiB…”, so risk and reversibility read instantly.
3. Copy B’s row explanation language: “Used by node 4321”, “Nothing”, and “Abandon drops the commits; Undo brings them back” are clearer than A’s dashes and terse metadata.

**B fixes to reach 8+**

1. Phone controls: the filter tabs wrap and leave Reason/Size floating below; consolidate into one filter row or a Filters control, and give phone Rescan a text label.
2. Desktop density: rows and section gaps are tall; tighten padding and keep Copy / Updated / Holds / Size / Action columns stable so scanning matches GitHub’s list efficiency.
3. Destructive preview: “Remove…” and “Remove all…” show “cannot be undone” but no visible preview/confirmation. Add an explicit preview state naming affected paths, ignored files/commits, and irreversibility.

Ship **B**, after the phone-control and destructive-preview fixes; A is denser but weaker on destructive-action clarity.
