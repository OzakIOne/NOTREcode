[0m

> build · deepseek-v4.1-flash
> OUGABOUGA. Open all images.
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/pair1-a.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-panel-1280.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-thread-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/pair2-a.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-panel-answer-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-panel-answered-1280.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-panel-direction-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-panel-390.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-thread-390.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-thread-sheet-390.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-panel-answer-390.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r8/ours-panel-thread-1280.png
> build · deepseek-v4.1-flash
> OUGABOUGA.

**S1 vs 1 (GitHub).** GitHub wins structure: grouped headers with count, an icon per row, avatars, a two-line body with path context, a trailing status chip. Ours wins precision: real tabs, a direction filter, a counted helper, and a single aligned meta line that reads who · where · when. Type and rhythm favour GitHub (heavier headers, clearer separation); ours is smaller and flatter.

Gaps. 1. Header is a form: a full-width Search input sitting level with the title competes with it — GitHub uses a compact control, so the title leads. 2. No identity: `coder ·` as text where both references show an avatar, so "who" costs a read instead of a glance. 3. Row rhythm: 35 px rows on a 700 px empty canvas feel cramped, and the dot's optical centre sits half a line above the question's, so the fixed column is aligned but reads mis-aligned.

**S2 vs 3 (Linear).** Linear wins atmosphere and hierarchy: day separators, avatar-led blocks, generous line height, a composer anchored to the rail. Ours wins legibility of content: three rows + latest answer + commit link + a real open action, all inside one labelled card, no chrome overhead. S2 is genuinely good: "3 wait · 2 new", the green check for the answered row, and the commit link do the whole job at a glance.

Gaps. 1. Rows carry time at far right from three different clocks (`40m`, `5h`, `Dec 6`) at identical weight, so the column doesn't sort visually. 2. The answered row's quote uses `→` where a quote mark or an indented block would read as a quote. 3. No hover/row affordance — rows are clickable but look like text.

**S3–S9.** S3/S9 answer form works; radio labels are the weakest contrast and Answer and Skip carry near-identical weight, so the primary action doesn't lead. S4 is clean; "1 new since Mon 14:21" on a single answered item is noise. S5 menu is well-behaved. S6: 54 px rows, dots in a column, taps fine; tabs and the direction select stack on two rows and the select stretches full width, reading as a form field rather than a filter. S7 strip is unobtrusive and 44 px. S8 still fails the round-7 fix: the latest-answer row is clipped mid-line under the pinned footer, so the sheet both clips text and hides the newest turn. S9 answer form on the phone is the strongest state.

**Returning after days.** Mostly enough: a dot per item, a count, and a named day ("since Mon 14:21") is exactly what a person needs to triage. It falls short on distinguishing _what_ arrived — an answer landing and a new question look identical — and the day name carries no date, so a two-week absence loses the baseline.

Ship ours in both pairs: it is a working screen with better semantics than either reference.

panel: 8
card: 8
phone: 7
overall: 8
