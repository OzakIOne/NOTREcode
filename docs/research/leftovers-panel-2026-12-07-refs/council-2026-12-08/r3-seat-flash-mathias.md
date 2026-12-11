| axis    | A   | B   |
| ------- | --- | --- |
| layout  | 8   | 7   |
| density | 7   | 8   |
| type    | 7.5 | 8   |
| states  | 8.5 | 7   |
| polish  | 7.5 | 8   |
| phone   | 7.5 | 6.5 |
| overall | 7.5 | 6.5 |

**3 things B should copy from A**

1. **Risk-first grouping with action verbs:** A’s “Holds work / In use / Holds ignored files / Safe to remove,” per-group count + size, and Land / Save files / Remove labels read safer than B’s “Reason” column.
2. **Expanded-row safety copy:** keep A’s explicit “1 ignored file a removal would delete,” “looks secret,” and “Abandon drops the commits; Undo brings them back” near the destructive choice; B hides or weakens this.
3. **Batch safe removal:** A’s “Select all” + “Remove all 2 · 2.2 GiB…” in the Safe group is clearer than B’s select-all without a visible bulk action.

**3 fixes for A to reach 8+**

1. **Fix header consistency:** A only shows column labels in “Holds work”; later groups lose Copy/Updated/Holds/Size/Action labels. Repeat a compact header per group or use one shared, sticky column grid.
2. **Tighten density:** A is vertically loose: reduce group padding, row heights, and repeated helper lines; use B’s single-line Reason/Work summary where possible.
3. **Phone completeness:** A drops the Holds work / In use / Ignored files / Safe chips on phone and keeps small targets. Restore a horizontally scrollable filter row, keep “cannot be undone,” and enlarge checkbox/action hit areas to 44 px.

**Ship:** A — safer, clearer destructive/reversible states, though it needs density and header cleanup.
