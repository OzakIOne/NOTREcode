# Discover's filter column and release dates (2026-12-07)

Question: the owner's `steam-filters.webp` asks Discover (the plugin marketplace) to work like the Steam store — a filter column on the RIGHT with multi-select checkboxes, a count per option, and each card or row showing the plugin's version and latest release date — with the column becoming a sheet on a phone. This note records what the references do, what was copied, and what the visual council scored.

## What the references do

1. **Steam store search (the owner's capture, `steam-filters.webp`)** — results on the left, a `Narrow by…` column on the right: one heading per group (`Narrow by tag`, `Narrow by price`), a checkbox and a right-aligned count per option, and each row carries its release date (`10 Nov, 2026`) and price. Checkboxes inside one group are ORed; groups narrow each other, and a count is what the option holds under the other groups. A phone gets the same groups in a sheet.
2. **VS Code Marketplace** _(recall, not captured)_ — one list, filters in the toolbar; fewer facets, no per-option counts. Rejected as the model: the owner asked for Steam's column and counts.
3. **Obsidian community plugins** _(recall, not captured)_ — categories as a single group with counts; no multi-select. Its card rhythm (glyph square, name, description, badges at the foot) was already copied in the previous round.

## Verdict

| Element                | Best reference | notrecode before                            | Verdict                                                                                       |
| ---------------------- | -------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Facet placement        | Steam          | a chip bar above the grid (single-select)   | copy: one column on the RIGHT                                                                 |
| Within-facet selection | Steam          | one value per facet                         | copy: checkboxes, ORed inside a facet                                                         |
| Counts                 | Steam          | counts on chips, narrowed by state + search | copy: a count per box, under the search and other facets                                      |
| Version on the card    | Steam          | only on a plugin's page                     | copy: `v0.1.0` in the card's foot                                                             |
| Release date           | Steam          | nowhere                                     | adapt: `Updated 7 Dec 2026`, the commit date of the last change to the plugin's own directory |
| Phone                  | Steam          | chips inside the Display menu               | copy: a bottom sheet behind a Filters button, sticky `Show N plugins`                         |

## Data

The catalog (`plugins.catalog`) carries the plugin's `version` already. It had no release date: `marketplace.gen.json` is generated from `features.json` and catalog pages, which hold none. The date is read at runtime by the plugin manager (`Marketplace.updatedDates`): `git log -1 --format=%ct -- plugins/<id>` in the checkout the build runs from, so it is the last change this build ships, not a publish date. A build without a checkout (a package, a release binary) and a release only the public catalog lists have no date, and a card then shows only its version. The read is lazy (first catalog answer) and kept for the run, so a boot that never opens Discover runs no git. A registry publish date is deferred (`plans/31-deferred.md`).

## Councils

Pairs: our 1280 capture against the Steam crop from the owner's sheet, then our 390 sheet against the same reference; the sides were shuffled per seat (seat 1: ours first; seat 2: reference first), and the scores below are after unblinding.

1. Round 1, DeepSeek 4.1 Flash on `opencode-go-mathias`: ours **8** and **8**, reference 5 and 3. Gaps it named for the reference: our reading order, legible card metadata, aligned counts, the mobile sheet with a close control and the sticky `Show 117 plugins`.
2. Round 1, DeepSeek 4.1 Flash on `opencode-go-alex`: ours **8.5** and **8.5**, reference 5.5 and 3.5. It named the same gaps, and called our states (Enable/Disable, counts) clearer than the reference's.

Median of our side: **8.25** (8, 8, 8.5, 8.5) — above the bar. No round 2.

## What landed

`plugins/plugin-manager/src/ui/discover/discover.ts` draws the column (categories, state, source, badges, a count by each box) on the right; each box joins or leaves its facet, and the set is the panel's own URL state (`p.discover.<panel>.categories`, `.states`, `.sources`, `.badges`), so two Discover panels filter independently. A phone draws the same groups in a sheet behind the toolbar's Filters button. Cards and rows carry `v<version>` and `Updated <day>`.

Captures: `apps/web/artifacts/r75-ui/sheet-filters-1280.png`, `sheet-filters-390.png` (main | after | reference), plus `filters-1280.png`, `filters-two-1280.png`, `filters-390-sheet.png`, `filters-390.png`.

## Gaps left on purpose

1. A registry release has no publish date in the catalog; the deferred row asks for it.
2. The date is the last commit, not a release: labelled `Updated`, as the lead asked.
3. A pane narrower than 28 rem shows the phone sheet, not a squeezed column (the same rule the rest of the web UI uses).
