# Context column chrome: the places menu in the top layer

The Changes card's places menu (the chevron beside Review) hung off the chevron in place, so the card and the column
clipped its left half. It is now ui-kit's Menu, a popover in the top layer placed against the chevron and flipped or
shifted to stay inside the window (the thread row's ⋯ and the start bar's Runs on use the same menu).

| File                         | Viewport       | Scheme | Fixture                                                                                  | Steps                                                                 | `--expect`                                    |
| ---------------------------- | -------------- | ------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------- |
| `desktop-01-places-menu.png` | 1280×800       | light  | scratch dev app (`--project` a fresh jj repo), one thread with its own workspace, edited | open the thread, press `Open Review in…` in the column's Changes card | every row whole, left of the card's edge      |
| `phone-01-places-menu.png`   | 390×844, touch | light  | same instance and thread                                                                 | open the thread, the strip's sheet, then `Open Review in…`            | every row whole inside the window, 44 px rows |

Both from `NOTRECODE_SCREENSHOTS=1 ./node_modules/.bin/vitest run --project system apps/web/test/context-chrome.system.test.ts`
(scripted model, no tokens), 2026-12-11, `main@origin` 03392ac7 plus this change. The same test checks that folding and
showing the column keeps the header's diff stat and Share mounted.
