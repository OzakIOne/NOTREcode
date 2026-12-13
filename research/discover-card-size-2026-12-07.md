# How should Discover size its cards, picture its list rows and draw a plugin with no screenshot?

Owner round 69 (2026-12-07), on the Discover page: the grid has one card size; the list shows a grey box with the
plugin's name instead of its picture; a plugin with no screenshot ("advisor", "Agent runtimes") is a big grey box with
its name.

## References

Captured at 1280 and 390 on 2026-12-07 (`apps/web/artifacts/r69-discover/raw/ref-*`, kept out of the repo; the sheets
carry them):

1. **Notion gallery view**: Layout › Card size, Small / Medium / Large, saved with the view, next to the layout choice;
   the size changes the column width, the cover keeps its ratio _(recall for the menu; the help page
   <https://www.notion.com/help/galleries> shows the gallery)_.
2. **Raycast `Grid`**: `itemSize` small / medium / large (later `columns`), one setting per grid
   (<https://developers.raycast.com/api-reference/user-interface/grid>).
3. **Finder / Photos**: one size control for the whole icon view, kept per window _(recall)_.
4. **Steam search** (<https://store.steampowered.com/search/?term=editor>): each list row leads with the item's capsule
   picture, about 120 × 45, name and meta beside it.
5. **Obsidian community plugins** (<https://obsidian.md/plugins?search=calendar>): every plugin without a picture is a
   square glyph tile on a colour of its own; List / Cards toggle beside the sort.
6. **VS Code Marketplace** (<https://marketplace.visualstudio.com/vscode>): a card with no banner is its icon centred on
   the card's own surface, never an empty frame.

Figma Community and the Chrome Web Store refused the headless capture (403, consent wall).

| Element               | Best at it        | notrecode before            | Verdict                                                                 |
| --------------------- | ----------------- | --------------------------- | ----------------------------------------------------------------------- |
| Card size             | Notion, Raycast   | one size                    | copy: Small / Medium / Large select beside Grid/List, grid only         |
| Where the size lives  | Notion (per view) | —                           | adapt: the panel's own URL state (`p.discover.<panel>.size`, rule 7, 8) |
| List row picture      | Steam             | grey box with the name      | copy: the card's screenshot, 96 px (64 on a phone), same crop as cards  |
| No screenshot         | Obsidian, VS Code | grey 16:9 box with the name | copy: glyph on a square of the plugin's colour, centred on its tint     |
| Colour per plugin     | Obsidian          | —                           | adapt: the Agents directory's six identity tints, hashed from the id    |
| Glyph when none given | VS Code (generic) | the name                    | adapt: the first category's icon, else a package                        |

What none of them do that notrecode needs: two Discover panels side by side keep their own size, and a link carries it.

## Built

1. `discover-component.ts`: `discoverUrl` (`PanelUrl`, field `size`), the Card size segment (in the Display menu since round 4), three grid column widths
   (200 / 300 / 440 px; small is two across a phone, large keeps the whole 16:9 picture on a phone), a small card hides
   its badge row (the switch says the state).
2. Rows read the same screenshots the grid reads (one `shots` cache, six reads at a time); a row's tile shows the image,
   an empty frame while it is read, the glyph tile when there is none or it failed.
3. `shell/children.ts`: the shell's own panel islands get `IslandInstance` (the panel id), so any `PanelUrl` state in
   them is that panel's. Before, Discover's size was written as `p.discover.size`, shared by every panel.
4. Not used: the artifacts plugin's server thumbnails (`artifacts.get include: thumbnail`) serve stored artifacts, not
   plugin manifest screenshots, and the plugin manager would need a dependency on artifacts for them; the list reuses the
   grid's `plugins.asset` reads instead.

## Captures

`apps/web/artifacts/r69-discover/sheet-{size,list,noimage}-{1280,390}.png`: main | after | reference.

## Visual council

Blinded pairs (ours against the reference, sides shuffled per pair): list 1280 (Steam), no-image 1280 (Obsidian), small
1280 (VS Code), large 1280 (Obsidian cards in round 2–3, Notion's help page in round 1), list 390, no-image 390. Seats:
GPT 6.2 Sol (`codex exec -s read-only`) and DeepSeek 4.1 Flash (`flash-seat.sh --image`, pixels). The Opus seat was not
run: `claude -p` could not be shown to avoid the account the brief excludes.

| Round | Changes before it                                                          | Flash (ours, median) | Sol (ours, median) |
| ----- | -------------------------------------------------------------------------- | -------------------- | ------------------ |
| 1     | first build                                                                | 6.75                 | (seat failed)      |
| 2     | rows 120 px (Steam), aligned switches, large cards less zoomed             | 7                    | 5.75               |
| 3     | small cards icon-led (VS Code tiles, no screenshot read), semibold names   | 6.5                  | 6                  |
| 4     | Display menu (Linear); compact no-image cards at medium/large (Obsidian)   | 6.25                 | 6.5                |
| 5     | phone rows: two lines of pitch, narrower picture and switch; one-line note | 7.25                 | 6.25               |

A first round-5 run judged stale captures (the capture had failed under load) and was discarded; the table holds the
rerun.

Our pairs' scores swing between rounds on unchanged pairs (Flash: no-image 1280 8.5 → 7 → 7, list 390 8 → 7 → 6), so
the median sits at 6–7 and has not reached 8. What both seats repeat:

1. Phone: the results started below the fold, under the search, the state segment, the layout row, the catalog note
   and the chips. Done in round 4: Linear's Display menu (view, card size, grouping; on a phone also the state and the
   categories), and the catalog note is one line on a phone. Phone results start at about 245 px instead of 470 px.
2. A plugin with no screenshot as a compact card (Obsidian's icon beside the title) instead of a tinted 16:9 frame. Done
   in round 4.
3. Marketplace metadata (publisher, installs, rating) the catalog does not carry: skipped.

Rounds 4–5 (after the Display menu and the compact cards):

1. The asks reverse themselves. Rounds 1–3 asked for icon-led compact cards in place of the tinted 16:9 frame; round 5
   asks for "a fixed-ratio thumbnail with an icon, never an oversized card area", the round-1 design. Both seats score
   the medium grid's mixed geometry lowest (5.5–6.5) whichever way it is drawn.
2. Both blame the screenshots themselves: at card size the catalog's captures are mostly empty window chrome. That is
   each plugin's screenshot content, outside Discover.
3. Sol named the product under review in rounds 2, 4 and 5 (`codex exec` sees the repository), so its rounds are not
   blind.
4. Asked and not done: drop the catalog note and move Refresh into the toolbar (its stale and unreachable wording is
   pinned by its own tests), quieter per-card switches (the owner's one-click switch, round 34 item 5).
