| axis    | A   | B   |
| ------- | --- | --- |
| layout  | 7.5 | 7.5 |
| density | 6.5 | 8   |
| type    | 7   | 7.5 |
| states  | 7   | 8   |
| polish  | 7.5 | 7.5 |
| phone   | 7.5 | 6.5 |
| overall | 7   | 7.5 |

**3 things A should copy from B**

1. Action consequence microcopy: “keeps a bookmark”, “copies them out”, “cannot be undone”. A’s destructive/reversible states are less explicit.
2. Column headers in the opened row’s commit/ignored-file detail; A’s detail rows lack headers, slowing scan of hash/date/lines/local-only.
3. Phone sort controls and explicit reason/status labels; A’s phone drops sorting and leans on color/section context.

**3 fixes for B to reach 8+**

1. Phone: restore visible per-row checkboxes and a bulk “Remove all” footer. “Select all” currently appears without row checkboxes.
2. Filter strip: stop cropping “Safe” at 390 px; make it wrap or clearly scroll with edge affordance.
3. Desktop/phone destructive state: add the missing bulk remove affordance and repeat “cannot be undone” on phone Remove. Shorten long hashes so Subject keeps width; raise tiny table labels.

**Ship:** B — stronger desktop hierarchy and state clarity, but fix phone selection/destructive states before shipping.
