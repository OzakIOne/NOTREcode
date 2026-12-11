| axis    |   A |   B |
| ------- | --: | --: |
| layout  | 8.5 | 7.5 |
| density | 7.5 | 8.5 |
| type    |   8 |   7 |
| states  |   8 | 8.5 |
| polish  | 8.5 |   7 |
| phone   |   8 | 6.5 |
| overall |   8 |   7 |

**B should copy from A**

1. Phone layout: stacked card rows with real action buttons, not a compressed multi-column table with truncated paths.
2. Group hierarchy: clear section bands with counts/sizes, especially “Safe to remove”; make status groups primary instead of repeating “Reason” in every row.
3. Action/touch hierarchy: larger targets, one clear primary action per row, and destructive `Remove` as a button/red label rather than tiny inline action text.

**A fixes to reach a solid 8+**

1. Add explicit consequence microcopy under actions, borrowing B’s clarity: `Land … keeps a bookmark`, `Save … copies them out`, `Remove … cannot be undone`, plus `Abandon … reversible`.
2. In the expanded commit preview, add column headers and full/copyable commit/change IDs; A’s preview reads without headers and abbreviates hashes.
3. On phone, keep one truncated workspace/path line under the name, and fix the clipped filter row so `Safe` is reachable/visibly scrollable; give destructive rows a text `Remove` label, not only a trash icon.

Ship A; B’s desktop density is useful, but its phone table and tiny targets are not shippable.
