# Panel places: the last place a kind was opened

Owner ask00012 → decision A, built as ask00037: the web shell remembers, per device, where each panel kind was last
put, as VS Code remembers a view's container; the places chevron's last row, Reset to default place, forgets it.

| File                          | Viewport       | Scheme                | Fixture                                                                                                   | Steps                                                                                     | `--expect`                                         |
| ----------------------------- | -------------- | --------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `desktop-01-places-menu.png`  | 1280×800       | light (default theme) | scratch instance (`up --project` a fresh git repo), one thread with its own workspace and a scripted turn | select `[data-thread=…]`, then the Changes card's `Open VCS graph in…` chevron            | `Reset to default place`                           |
| `phone-01-places-menu.png`    | 390×844, touch | light                 | same instance and thread                                                                                  | select the thread row, then `[data-context-strip]` (the sheet), then `Open VCS graph in…` | `Reset to default place`                           |
| `desktop-02-picked-right.png` | 1280×800       | light                 | same instance and thread                                                                                  | `Open VCS graph in…`, then `menuitem:Right sidebar`                                       | `VCS graph` — the panel opens in the right sidebar |

Tree: `main@origin` 319f1a73 plus this change's working copy (2026-12-09, `ask00037`). Both menus are one run of
`node verification/src/scratch/main.ts shot` per viewport on the scripted model (no tokens),
`NOTRECODE_VERIFY_DIR` at the run's evidence dir; the captures kept here are `place-reset-desktop-desktop.png`,
`place-reset-phone-phone.png` and `place-pick-right-desktop.png` from that dir. The phone opens the menu above the
chevron: under it, the sheet's edge cut the last rows (Main area visible, Bottom panel and Reset to default place not).

A wide pane opens the same menu under the chevron, and clicking a place moves the panel there (`desktop-02-picked-right`).
