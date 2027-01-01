# Web keyboard and navigation, Linear-grade (owner round 15, item 6)

Status: **S1, S1b, S2, S3 and S4 implemented (one revision each); S5–S8 open, S9 deferred.** Owner ask: everything keyboard accessible, navigation, keys,
UX and page layout follow the state of the art (Linear first; Raycast, VS Code, GitHub, Notion), audited on the running app,
desktop and phone.

## How this was audited (2026-12-04, `main@origin` = `ronulxwm`)

1. One scratch instance (`node verification/src/scratch/main.ts up`, scripted model, three threads `alpha`/`beta`/`gamma`),
   driven by two throwaway Playwright probes at 1280×800 and 390×844: 40 Tab presses from the top, landmarks and live
   regions, unnamed buttons, `aria-keyshortcuts`, palette and sheet open/close focus, Linear's keys pressed on the body
   (`/`, `J`, `K`, `C`, `Mod+/`, `Mod+B`, `Mod+[`, `Alt+↓`, `F6`), arrows and `J` on a thread row, Enter on a row.
2. Code read: the key table `apps/web/src/web/ui-control/commands.ts:285-312`, the shell's key streams
   `apps/web/src/web/shell/shell-subscriptions.ts:82-126`, the sheet's list `apps/web/src/web/views/shortcuts-list.ts:31-69`,
   the sheet `apps/web/src/web/views/shortcuts-component.ts:191-241`, the row keys
   `apps/web/src/web/views/thread-list-component.ts:1226-1231,2190-2197`, the existing walk
   `apps/web/test/keyboard-walk.system.test.ts`.
3. References: DSH/dshfiles `@dshfiles/shortcuts` (commands declare `keys`, the cheat sheet is derived from the command
   registry, `Mod+B` sidebar, `?`/`Mod+/` sheet, user-editable bindings: `~/dev/dshfiles/plugins/@dshfiles/shortcuts/src/client.tsx:91,102`,
   `editable-commands.ts`, `cheat-sheet-model.ts`); Linear's documented keys
   ([shortcutfoo cheat sheet](https://www.shortcutfoo.com/app/dojos/linear-app-mac/cheatsheet),
   [shortcut.fyi](https://shortcut.fyi/linear-shortcuts)): `⌘K` command menu, `/` search, `?` help, `J`/`K` and arrows move
   in lists, `G` then a letter goes to a view, `C` creates, `Esc` goes back, every tooltip prints its key.

## What already holds (keep it)

1. `Mod+K`, `?`, `G N`, `G S`, Escape stack for palette/picker/drawer, and every key bound to a typed page command
   (`commands.ts:291-307`); the sheet fails a test when a row and a handler drift (`test/shortcuts.effect.test.ts`,
   `test/shortcuts-commands.test.ts`).
2. Palette restores focus to its launcher, else the thread's composer (`shell/shell-update.ts:251-255`); probe: opened from
   `#thread-search` and `#open-settings`, Escape returned to each.
3. Settings: focus moves in, the tablist is roving, Escape returns to `#open-settings` (`keyboard-walk.system.test.ts:201-249`).
4. Every Tab stop on desktop and phone is named (0 unnamed buttons) and ringed, except the composer, whose ring is its card's
   by design (`keyboard-walk.system.test.ts:90-93`).
5. Row menu closes back to its `⋯` (`thread-list-component.ts:1129-1135`); rename field takes Enter/Escape (`:2162-2171`).

## Findings, ranked by user value

| #   | Finding                                                                                                                                                                                                                                                                                                                         | Evidence                                                                                                                                                         | Linear / reference                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| F1  | The `?` sheet is `role=dialog aria-modal=true` but never takes focus: opened from `#open-settings`, focus stays on the launcher behind the modal; Tab walks the page under it. Screen readers announce nothing.                                                                                                                  | probe: `sheetFromButton.focus = button#open-settings`; `shortcuts-component.ts:208-231` (no focus, no autofocus)                                               | Linear/Raycast/VS Code: help opens with the filter focused             |
| F2  | The thread list has no list navigation: ArrowDown and `J` on a focused row do nothing; every row is its own Tab stop (`tabIndex 0` ×N), so reaching the composer from the list costs one Tab per thread. The `<ul>` has no role or label.                                                                                        | probe: `rowArrowDown.from = to`, `rowsAreTabStops [0,0,0]`, `listRole UL role=null`; `thread-list-component.ts:2190-2197` binds only Mod+Enter, Escape and P/E/H/U | Linear: `J`/`K`/arrows move, one Tab stop per list (roving)           |
| F3  | Enter on a thread row opens it and drops focus on `<body>`: the next Tab starts from the page top (20 stops of chrome before the conversation on desktop).                                                                                                                                                                       | probe: `afterEnterOnRow.focus = body`; `shell-update.ts:282-295` (Selected sets a request, no focus command)                                                    | Linear: Enter opens the issue and focus lands in it                    |
| F4  | No next/previous thread key and no "search in list" key: `/`, `J`, `K`, `Alt+↓` on the body do nothing.                                                                                                                                                                                                                       | probe `keys.*: body url-changed=false`; `commands.ts:291-307` has no such binding; `shell-actions.ts` has no `thread.next`/`thread.previous`                     | Linear `/`, `J`/`K` in the issue view; Slack `Alt+↑/↓`                 |
| F5  | Shortcuts are not discoverable where the action lives: palette rows (`New thread`, `Open settings`, `Keyboard shortcuts`) print no key; only `#sidebar-palette` says `(⌘K)` in its label; `aria-keyshortcuts` appears once (`queue-component.ts:290`).                                                                          | probe `paletteKeyHints`, `keyshortcuts: []`, `titlesWithKeys: []`                                                                                                | Linear tooltips "Create issue C"; Raycast/VS Code palette key column  |
| F6  | The sheet's list is a second, hand-kept table beside `WebCommands.keys`; it misses the row keys P/E/H/U and claims "ArrowUp/ArrowDown move through the rows" under "Lists and panels", which only the palette and picker answer.                                                                                               | `shortcuts-list.ts:58-68` vs `thread-list-component.ts:1226-1231`; F2 probe                                                                                     | dshfiles derives the sheet from the command registry                   |
| F7  | No pane keys: the sidebar toggle, Back/Forward and pane focus have commands (`history.back`/`history.forward`, `shell-actions.ts:1466,1475`) but no key; `F6`/`Mod+B`/`Mod+[` do nothing; no skip link.                                                                                                                        | probe `Mod+B`, `Mod+[`, `F6`, `skipLink: []`                                                                                                                     | dshfiles `Mod+B`; VS Code `F6` parts; browsers `Mod+[`/`Mod+]`          |
| F8  | Landmarks: desktop exposes `main` (unlabelled), `header`, a status and the `log`; the thread sidebar is not a `nav`/`aside`, so a screen reader's landmark jump skips the list. Phone has `aside[Menu]` and `nav[Open panels]`.                                                                                                  | probe `landmarks` desktop vs phone                                                                                                                               | Linear: sidebar `nav`, main region labelled by the view                |
| F9  | Board item sheet: closing it leaves focus on `<body>` instead of the card that opened it (W12, asserted as a gap).                                                                                                                                                                                                             | `keyboard-walk.system.test.ts:284-287`                                                                                                                           | Linear: closing a peek returns to its row                              |
| F10 | Bindings are not remappable.                                                                                                                                                                                                                                                                                                    | `commands.ts:291` is a static array                                                                                                                              | dshfiles `editable-commands.ts`, VS Code keybindings                   |

## Slices (mechanical; disjoint files where possible)

Each slice: one revision, failing test first, gates from the batch rules, screenshots desktop + phone when it draws.

### S1 — the `?` sheet takes focus and gives it back (F1) — **implemented, own revision**

1. Files: `apps/web/src/web/views/shortcuts-component.ts`, `apps/web/src/web/shell/chrome-parts.ts`,
   `apps/web/src/web/shell/shell-update.ts`, `apps/web/test/shortcuts.effect.test.ts`.
2. The sheet's `init` runs `HtmlCommand.focus` on `#shortcuts-search` (desktop) or on the dialog itself, `tabindex=-1`
   (touch, so the phone keyboard stays closed: the rule `openSettings` follows, `shell-update.ts:219`) — the palette's
   pattern. A `Mount` on the sheet's section never ran inside the shell's lazy child (`Component.lazy`), though it ran under
   `BrowserHost` in a test: do not use `onMount` for focus in a lazy child.
3. `?` records the id of the control it was pressed on (`ShortcutsModel.from`); the shell's close runs the palette's
   `ReturnFocus` (launcher, else the composer).
4. Fails first: a happy-dom mount expects focus in `#shortcuts-search` (times out without the focus command); the pure
   update keeps `from` through a close.
5. Proof: scratch app probe at 1280 and 390 (touch): focus moves into the sheet and Escape returns it to `#open-settings` /
   `#thread-menu`. Tab still leaves the sheet: S1b.

### S1b — trap Tab inside the sheet (F1 remainder) — **implemented**

1. Files: `shortcuts-component.ts` only. Reuse the ui-kit `Dialog` Settings uses (`shell/settings-dialog.ts`) instead of a
   bare `section role=dialog`, which brings the trap, inert background and Escape. Test: Tab ×10 from the search stays in
   `#shortcuts`.

### S2 — thread list: roving focus, `J`/`K`/arrows, Enter lands in the thread (F2, F3) — **implemented**

As built: the list moved to `plugins/threads/src/ui/thread-list.ts` (scene test
`plugins/threads/test/thread-list-keys.effect.test.ts`). Enter already reached the composer through `SwitchThread`'s
`focusComposer`; the walk (`keyboard-walk.system.test.ts`) now asserts it on desktop and phone. The sheet's "Lists and
panels" group became "Palette and pickers" plus "Thread list" (the S5 split, done here).

1. Files: `apps/web/src/web/views/thread-list-component.ts` (row keydown at `:2190`, list `<ul>`), `shell/shell-update.ts`
   (`threadListAsked` → a step with a focus command), new `apps/web/test/thread-list-keys.effect.test.ts`.
2. Model gains `cursor: string` (thread id). Rows render `tabIndex = id === cursor ? 0 : -1` (first visible row when empty).
   `ArrowDown`/`J` and `ArrowUp`/`K` move the cursor over the visible rows in section order, skipping folded sections;
   `Home`/`End` jump; a `HtmlCommand.focus` on the row's ref follows each move (pattern: `returnFocus`, `:1135`).
3. `<ul role="list" aria-label="Threads">` (keep native list semantics; a listbox would fight the row buttons).
4. Enter (keyboard only, `detail === 0`) on a row: after `OpenThreadPanel`, a `MoveFocus` to the opened panel's
   `#message-draft` on desktop, the timeline log on touch. Mouse clicks keep today's focus.
5. Sheet rows: `J`/`K`, `Home`/`End`, `P`/`E`/`H`/`U` in a new group "Thread list" (`shortcuts-list.ts`) and the handler
   literals in `test/shortcuts.effect.test.ts:24-41`.
6. Fails first: scene with three rows: ArrowDown moves `document.activeElement` from row 1 to row 2; only one row has
   `tabindex=0`. Extend `keyboard-walk.system.test.ts` (on a fleet host): Enter on a row then `activeElement` is `#message-draft`.

### S3 — `/` focuses the thread search; `Alt+↑`/`Alt+↓` previous/next thread (F4) — **implemented**

As built: the list lives in a plugin, so it publishes its drawn order on `threadOrderChannel`
(`@notrecode/web-plugin/shell-channel`) and the shell keeps it as `threadOrder` (fallback: `threads.list` order). Alt+↑/↓ are ignored in a textarea and on a control whose
`aria-keyshortcuts` claims them (the queue row). Test: `apps/web/test/thread-next-previous.test.ts`.

`DECIDED` (lead, 2026-12-04): `Alt+↑`/`Alt+↓` open the previous/next thread, and the shortcut sheet lists them.

1. Files: `apps/web/src/web/shell-actions.ts` (new `threads.search.focus`, `thread.next`, `thread.previous` page commands,
   described input, exposure group `@ui`), `ui-control/commands.ts:291-307` (bindings), `shell/shell-subscriptions.ts`
   (`/` outside a field; `Alt+Arrow` anywhere except inside the composer, where `queue-component.ts:290` owns Alt+↑/↓ on a
   queued row only), `shortcuts-list.ts`, `test/shortcuts-commands.test.ts`.
2. Next/previous walk the list's visible order (the same order S2 uses: share the one pure `visibleOrder(model)`), open
   in the current panel. Phone: `/` opens the Threads switcher first, then focuses search.
3. Why `Alt+↑/↓` not bare `J`/`K` globally: `J`/`K` are list keys (S2); Linear's issue-view `J`/`K` would collide with
   keyboard scrolling of the timeline. Slack and VS Code move between conversations/editors with `Alt`+arrows.
4. Fails first: `shortcuts-commands.test.ts` names `thread.next`; a controller test runs `page.thread.next` on a three-thread
   snapshot and reads the focused thread.

### S4 — keys where the action lives (F5) — **implemented**

As built: `WebKeys` (`ui-control/key-bindings.ts`: the always-on bindings, `keysOf`, `keyCaps`, `bindingLabel`,
`ariaKeys`), small enough for the entry chunk the chrome's tips need; the caps hide on touch screens. A sequence (`G N`) has no `aria-keyshortcuts` form, so only its tip names it. Test:
`apps/web/test/keys-where-they-live.effect.test.ts`; screenshots `apps/web/artifacts/web-keyboard/`.

1. Files: `ui-control/commands.ts` (export `WebCommands.keysOf(commandId)`), `views/palette-component.ts` (right-aligned
   `kbd` per row, `Ui.kbdKey` from `ui/parts.ts:9`), `shell/sidebar.ts` + rail launchers (`title` "New thread  G then N",
   `aria-keyshortcuts`).
2. One formatter for ⌘/Ctrl: move `keyLabel` (`shortcuts-component.ts:31`) next to `keysOf` and import it in both.
3. Fails first: palette scene expects the `New thread` row to contain a `kbd` "G then N"; a scene expects
   `#sidebar-new-thread[aria-keyshortcuts]`.

### S5 — derive the sheet from the bindings (F6)

1. Files: `views/shortcuts-list.ts`, `ui-control/commands.ts`, the two sheet tests. Global groups come from
   `WebCommands.keys` + each command's title; only field-local keys (composer, list) stay hand-written, each with its
   handler literal. Fix the "Lists and panels" group: split into "Palette and pickers" and "Thread list".
2. Fails first: a test that every `WebCommands.keys` binding appears in the sheet (today `Mod+K`-while-open is a second
   row in the table and one in the sheet: the test makes the mapping explicit).

### S6 — pane keys and skip link (F7, F8)

1. Files: `shell/shell-subscriptions.ts`, `ui-control/commands.ts`, `shell-actions.ts` (`sidebar.toggle` if missing),
   `shell/shell-view.ts` (landmarks), `shell/sidebar.ts`.
2. `Mod+B` toggles the sidebar (dshfiles), `Mod+[`/`Mod+]` Back/Forward (only when not in a field), `F6`/`Shift+F6`
   cycles sidebar → tab strip → timeline → composer (VS Code). A visually hidden "Skip to conversation" link first in Tab
   order. Sidebar wrapped in `nav aria-label="Threads"`; `main` labelled by the open view's title.
3. Fails first: a Playwright walk (a fleet host) — first Tab stop is the skip link; `Mod+B` hides `#sidebar-toggle`'s region;
   landmark list contains `nav[Threads]`.

### S7 — board sheet returns focus to its card (F9)

1. Files: `plugins/backlog/src/ui/board.ts` (store the opening card id; on close `HtmlCommand.focus` it),
   `apps/web/test/keyboard-walk.system.test.ts:284-287` flips its `oneOf` to the card. Run on a fleet host.

### S8 — Escape stack as data (audit follow-up)

1. Today each overlay handles Escape on its own element plus the shell's (`shell-subscriptions.ts:96`, `chrome-parts.ts:73`,
   `sidebar.ts:52`, `thread-context-component.ts:371,530`). Make `page.overlays.dismiss` close the topmost overlay from
   `UiSnapshot.overlays` (sheet and Settings included, the QQ24 gap in `quality-web-2026-11-30.md`) and bind Escape once.
2. Fails first: controller test: sheet + palette open → one dismiss closes the palette only, a second the sheet.

### S9 — user-remappable keys (F10) — DEFERRED (lead, 2026-12-04)

Deferred to [plans/31](../31-deferred.md); meanwhile every binding stays data on its command (`WebCommands.keys`), so a
later `web.keybindings` setting only merges over it.

1. A `web.keybindings` config Schema (`Record<commandId, string[]>`), merged over `WebCommands.keys`; the sheet edits it
   (dshfiles `editable-commands.ts`). Ask before building: it adds a setting and a stored format.

## Order and ownership

S1 (done) → S2 → S3 (shares `visibleOrder` with S2: same executor or after S2) → S4 → S5 → S6 → S7 → S8. S7 is the backlog
plugin's files only and can run in parallel with anything. S9 waits for the owner.

## Decisions and bugs after S1b–S4 (2026-12-04)

1. `DECIDED` (notrecode lead, 2026-12-04): `Alt+↑`/`Alt+↓` also open the previous/next thread from the message box while
   its draft is empty (a draft keeps them for the caret and the queue row). Next slice, no code yet: the S3 listener's
   textarea exception checks the draft.
2. Bug, owned by this plan (open): on a phone, back on Threads after opening a thread, the Pinned group shows its count
   with no rows for a moment before the rows draw. Reproduce at 390 px with one pinned thread; the count and the rows
   must come from the same model update.

## Resume here

S1, S1b–S4 landed as their own revisions (S1b–S4 integrated on main with the request dedup and sign-in stacks). Next:
the empty-draft `Alt+↑`/`↓` slice and the Pinned group bug above, then S5 (derive the sheet's global groups from
`WebCommands.keys`), then S6.
