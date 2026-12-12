# PoC: row action panel (Mod+. on a focused row)

Status: proof of concept, 2026-12-05. Borrowed from Raycast's action panel (⌘K on the selected item, ↵ primary,
⌘↵ secondary, Esc back) and Linear's contextual command group; phone side from iOS's long-press menus.

## What it does

1. A plugin declares a **row kind** as data: a new `RowKind` entry in `ui.contributions`
   (`packages/runtime-contracts/src/ui.ts`): the kind (`thread`), the element attribute that carries a row's id
   (`data-thread`, or `id` after a `prefix`), the input field names an operation uses for it (`threadId`, `thread`), an
   optional operation filter (`plugins.*`) and the `primary` operations listed first. No view writes code for it.
2. Four owner plugins declare one each: threads (`thread`), runs (`run`), backlog (`backlog-item`, the board card's
   `#backlog-card-<id>`), plugin manager (`plugin`). Turning a plugin off removes its kind; with none on, Mod+. does
   nothing and `page.palette.forobject` names the plugins to turn on.
3. With such a row focused, **Mod+.** runs the typed page command `page.palette.forobject { kind, id, label }`: the
   palette opens on that row's actions alone, a nested page under Everything. The actions are generated: every exposed
   operation (`tools.list`) whose input takes one of the kind's fields as a required top-level text
   (`apps/web/src/web/views/row-actions.ts`, using the same `fieldsOf` derivation as the CLI flags and the palette's
   forms). Order: `primary`, then operations the id alone completes, then the rest.
4. The first row shows Enter, the second ⌘ Enter; **↵** opens the highlighted operation's form, **⌘↵** the secondary's. The form
   opens with the row's id filled in and, when nothing else is required, Run focused: a second ↵ runs it. Writes keep
   their normal form, confirmation checkbox (destructive) and result. **Esc** goes back one level: form → actions →
   Everything → closed.
5. **⌘K** on a focused row is unchanged (Everything) except that the row's first two actions and an `All N actions ›`
   row lead the list (Linear's "This thread" group). Typing searches everything as before.
6. On a **phone** a 500 ms long press on such a row runs the same command; the palette opens as a sheet on the bottom
   edge, and the click/contextmenu that follow the press are swallowed.
7. Agents get it through WebMCP as `page.palette.forobject` (authority `any`); the shortcut sheet lists Mod+.

## Screenshots

Desktop 1280, from `apps/web/test/row-actions.system.test.ts` with `NOTRECODE_SCREENSHOTS=1`:

![Mod+. on a thread row](../../apps/web/artifacts/poc-2026-12-05/row-action-panel/desktop-01-thread-actions.png)
![⌘↵: Fork's form, thread filled in, Run focused](../../apps/web/artifacts/poc-2026-12-05/row-action-panel/desktop-02-fork-form.png)
![⌘K on a row: its first actions lead Everything](../../apps/web/artifacts/poc-2026-12-05/row-action-panel/desktop-04-palette-on-row.png)

Phone 390, long press on a thread row:

![Long-press sheet](../../apps/web/artifacts/poc-2026-12-05/row-action-panel/phone-01-long-press-sheet.png)

## Proof

1. `apps/web/test/row-actions.test.ts` (unit, real contracts and real declarations): a thread row lists
   `threads.archive` (field `thread`) then `threads.fork` (field `thread-id`), rename after them; runs list cancel then
   retry; the backlog's generic `id` does not match `inbox.get`; `plugins.update` (optional id) is not a plugin action.
2. `apps/web/test/row-actions.system.test.ts` (real app, scripted model): focus a thread row's control, Mod+., Archive
   and Fork listed first with their keys; ⌘↵ forks that thread (a second row appears); Esc, ↵ archives that same thread
   (its row leaves); Esc steps back to Everything then closes; ⌘K on a row leads with the actions; the phone's long press
   opens the bottom sheet. Passed 3/3 consecutive local runs before the rebase onto main, and again after it.
3. Not proven: the plugin-off path (no kind declared → Mod+. does nothing, `page.palette.forobject` names the plugins to
   turn on) is code-read only; the run, backlog and plugin kinds are not driven in a browser.

## What worked

1. The registry already describes every exposed operation's input as JSON Schema, so a kind → field table is enough to
   generate the panel: no view code, and a plugin that exposes a new operation on threads gets a row for free.
2. Reusing the palette's nested page (`page:object`) gave tabs, Backspace and the heading for free.
3. Reusing `page.palette.tool` for each row kept every row a typed command (golden rule 12) and writes on their normal
   form.

## What did not work (open issues)

1. **Too many actions.** A thread matches 45 exposed operations (context inspector, annotations, handoff…). The panel
   needs curation: a short default list per kind (primary + a few), the rest behind "All actions", or queries hidden.
2. **Focus lost after Archive.** Archiving the open thread closes its tab and the layout moves the focus to the rail
   behind the palette, so Esc no longer reaches the palette. The test clicks back into the form. Fix: the palette should
   keep the focus while it is open (a focus trap), a shell change outside this PoC.
3. Labels come from operation ids (`Threads: Archive`) because most exposures carry no human `title`.
4. The phone tab row truncates the `Thread: …` tab; the sheet is the palette's height, not content-sized.
5. Long press is a 500 ms wall-clock timer plus a 1 s click/contextmenu swallow; checked in Chromium with synthetic
   touch pointer events only, not on a real iPhone or Android device.
6. Only the thread kind is browser-tested. Run, backlog and plugin kinds are declared and their matching unit-tested,
   but not driven in a browser.

## Attempts tried and dropped

1. **One new `row-actions` plugin holding every kind** — dropped: a kind belongs with the plugin that owns the rows and
   operations, so it disappears with it (any-plugin-off), and a new built-in meant five pinned lists for no gain.
2. **⌘K on a focused row opening the actions alone** (Raycast's exact behaviour) — dropped: someone who clicked a row
   and presses ⌘K to search would get only actions. ⌘K now keeps Everything with the actions leading; Mod+. is the
   direct key.
3. **One id field per kind** — dropped: `threads.archive` names the thread `thread`, `threads.fork` names it `threadId`
   (and the CLI renames fork's flag to `thread`). `fields` is a list.
4. **Matching on the field name alone** — dropped for generic names: the backlog card's `id` matched `inbox.get`. Kinds
   with a generic field add an `operations` filter.
5. **↵ / ⌘↵ glyphs as the row keys** — dropped: the row's `aria-keyshortcuts` is generated from the binding, so the keys
   are the shell's grammar (`Enter`, `Mod+Enter`) and print as `Enter`, `⌘ Enter`.
6. **⌘1–⌘9 for rows 3–9** ("every row shows its shortcut") — dropped: Chrome reserves ⌘1–9 for tab switching and
   Option+digit types characters on macOS. Only ↵ and ⌘↵ are bound; other rows show no key.
7. **↵ running the operation directly** — dropped: writes must keep their form and confirmation. ↵ opens the form
   pre-filled with Run focused, so a read or a simple write is two ↵.
8. **Row label = the row's first text line** — dropped: a thread row's first line is its state (`Idle`). Kinds name a
   `labelPart` (`row-title`).
9. **Row lookup in the page's entry** — dropped: entry +290 B gz on top. **A lazy chunk importing the shell model** —
   dropped: Rolldown split the model into a shared initial chunk (initial +2.4 kB). Kept: a lazy `shell/row-press.ts`
   (809 B gz) importing nothing of the shell's. Cost that stays: entry +506 B gz, initial +~480 B gz on current main
   (59 025 → 59 531 / 316 862); budgets raised to 59 650 / 316 980 with the numbers next to them.
10. **The shell's Escape skipping presses inside `#palette-body`** — dropped: the body redraws synchronously, so the
    pressed control is already detached when the document listener runs. It now skips a press whose default the body
    cancelled.
11. **Command id `page.palette.forObject`** (the brief's name) — dropped: page command ids are lowercase
    (`UiCommandDefinitionError`); it is `page.palette.forobject`.
12. **Keeping the row through the shell's normal row run** — the palette reset its state before running a row's
    command, which lost the row before the form opened; it now keeps the row while the palette stays open and drops it
    when a command closes the palette.
13. **File chips** — not attempted beyond a look: markdown file chips (`data-file-path`) are the shell's, and no exposed
    operation takes a workspace path the way a chip names it; left out.

## Open questions

1. Should ⌘K on a row open the actions directly (Raycast) and leave Everything one Esc away, instead of leading
   Everything?
2. Is a per-kind curated list (data in `RowKind`) the right fix for the 45-action thread panel, or should exposures
   gain a `rowAction: true` flag?
3. Should the palette trap focus while open (fixes issue 2 for every form, not only this one)?
4. Mod+. is on whenever the owning plugin is on (no separate switch). Keep, or add a `web.rowActions` setting?

## Recommendation

**Iterate.** Keep the `RowKind` contract, the matcher and Mod+. (cheap, generic, fully typed). Before shipping: curate
the list per kind, add a palette focus trap, give the main exposures human titles, and browser-test one more kind (runs).

## Decisions (2026-12-05, maocode lead)

1. DECIDED: a row kind names its actions: `RowKind.rowActions`, at most eight operation ids in order, replaces matching
   every exposed operation that takes the row's id (a thread row matched 45). `operations` and `primary` are gone; the
   first two still answer Enter and Mod+Enter (`apps/web/test/row-actions.test.ts`).
2. DECIDED: with a row focused, ⌘K lists all of the row's curated actions above Everything, replacing the
   first-two-plus-All-actions row (`apps/web/test/row-actions.system.test.ts`).
3. A form a row filled completely opens on its last step, so Enter runs it, and Escape goes back to the row's actions.
4. Still open: a palette focus trap after an action closes the row's tab, human titles for the main exposures, and a
   browser test on a second kind (runs).

## Landed (2026-12-05)

1. On by default: a row kind needs no switch; it is on whenever the plugin owning the row is (threads, runs and the
   plugin manager on a fresh install; backlog once that plugin is on).
2. The curated lists, checked against the real contracts (`apps/web/test/row-actions.test.ts`): Thread — Archive,
   Fork, Rename, Unarchive, Export, Set Project, Diff; Run — Cancel, Retry, Pause, Resume, Get, Timeline, Fork; Backlog
   item — Get, Claim, Start, Done, Move, Comment, Update, Release; Plugin — Info, Disable, Enable, Configure, Remove.
   `plugins.update` and `plugins.permissions` were listed but take the id only optionally, so they never showed: dropped.
3. Under the row's heading (`Thread: Fix login`) an action reads as its verb (`Archive`, `Set Project`), not
   `Threads: Archive`; the operation id stays in its search words.
4. Still open: the palette focus trap after an action closes the row's tab, and a browser test on a second kind.
