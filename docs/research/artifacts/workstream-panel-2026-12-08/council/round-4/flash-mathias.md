Round-3 diagnosis is not fixed on the candidate list or item detail: status text still repeats down the list, and the item overlay is mostly empty canvas rather than structured data.

**Pair 1 — grouped list**

- **1-a: 9** — disciplined row grid, strong hierarchy, useful metadata density.
- **1-b: 5** — repeated “Not started / In flight” labels and a large unused right side. Copy 1-a’s row grid and secondary metadata (priority/date/owner/labels), compact status chips, and stronger group headers with counts/actions.
- **Ship:** 1-a.

**Pair 2 — item detail / ask**

- **2-a: 9** — clear title/property strip, grouped sections, meaningful empty states, strong actions.
- **2-b: 5** — sparse and under-structured; 2-c adds actions but still floats in dead space. Copy 2-a’s property row, explicit Relationships/Threads/Commits blocks, and persistent action placement.
- **Ship:** 2-a.

**Pair 3 — board**

- **3-a: 9** — rich cards with ownership, labels, estimates, and clear column hierarchy.
- **3-b: 6** — counts/hierarchy are decent, but cards are under-informative and columns fall into empty vertical space. Copy 3-a’s card metadata, avatar/owner cues, and tighter card rhythm.
- **Ship:** 3-a.

**Phone — 6**
List is readable, but still repeats status under every row. Detail pages waste most of the viewport; actions appear only on the ask and feel detached. Board is cramped, two-column-ish without a clear horizontal-scroll affordance. Fix: sticky detail action bar, denser metadata sections with collapsible empty states, and one-stage-per-view board or snap-scroll columns with visible affordance.

```
1-a: 9
1-b: 5
2-a: 9
2-b: 5
3-a: 9
3-b: 6
phone: 6
```
