---
work: plan
id: keysanyw
workstream: rcjhw814
short: Shortcuts
audience: internal
---
# A key of their own for any action

**Status: `PROPOSED`, 2026-12-27 — a study and a design, no product code.** Owner ask `ask00042`: "Configurable
keybindings for any operation or composition (megacook)"; the intent is already in VISION 116 ("missing: remapping keys") and VISION 24 ("missing:
chords"). Base `main@origin` `5f567642cd7`; every path was read in source there and no figure comes from a run. Council round 1 ran, two seats, §7;
the Opus seat and the owner come next.

## 1. What exists today

### 1.1 The web page

One table decides every key the page answers outside a field, and every entry is a command id (golden rule 12):

- `apps/web/src/web/ui-control/key-bindings.ts:20-39` — the page's own 12 keys (`Mod+K`, `Mod+F`, `Mod+Alt+I`, `Mod+Alt+S`, `Mod+Alt+Shift+S`, `?`, `/`, `Alt+ArrowUp/Down`, the sequences `G N`/`G S`/`G M`) as data; `:44-53` the keys it keeps (its own, `Escape`, `Mod+.`, `Mod+Enter`, `Alt+Enter`, `Shift+Enter`, `Mod+`{A,C,F,L,N,Q,R,T,V,W,X,Z}); `:56-92` `contributed()`, which drops a plugin's `PageCommand.keys` claim when the page keeps the key or two commands claim it; `:98-149` one grammar (`chordOf` reads the physical `code`, so ⌥ on a Mac still names `D`) and one set of printers (`bindingLabel`, `keyCaps`, `ariaKeys`, `appleKeyboard`).
- `ui-control/commands.ts:44-62` — every action becomes a `UiCommand` (id, label, input Schema, authority, affects, `when`); `:106-124` `WebCommands.keys(actions)` is each action's declared keys then that table, first `when` that holds wins.
- `shell-actions.ts:3592-3608,2192,2206` — the only four actions declaring `keys`: `overlays.dismiss` (Mod+K, Escape while the palette is open), `menu.toggle` (Escape on the drawer), replay's `,`/`.`/Escape.
- Dispatch: `shell/shell-subscriptions.ts:244-300` `keyOutcome` (Mod+K, Mod+., Escape, `/`, Alt+↑/↓, replay keys are decided *before* the table), `:302-320` the native listener (preventDefault synchronously), `:322-351` `sequences()` (`key-sequence.ts:36-56`, 1500 ms), `:846-852` toast undo; a press becomes `PressedShortcut` (`shell-update.ts:1675`) → `pressedKey` (`:1124-1137`) → `run-command.ts:41-52` → `run(id, input, { _tag: 'human' })` (`:28-39`, `packages/ui-control/src/controller.ts:29`).
- Plugins declare default keys as data (`packages/runtime-contracts/src/ui-contribution.ts:1156-1162`): at most two, a `Mod`/`Alt` chord with a letter or digit, or a `G`-then-letter sequence. A key always sends `{}` — `PaletteCommand = { id, input }` (`palette-command.ts:9`), and `run-command.ts:51` hard-codes the empty input.

### 1.2 The terminal UI

Keys are decoded in `apps/tui/src/input/raw.ts:8-125` and `apps/tui/src/input/keys.ts:38-77`, then routed through the same `@notrecode/ui-control` controller (`apps/tui/src/app/ui-control.ts:729-741`, `apps/tui/src/app/update.ts:1427-1450`). A key table as data exists (`apps/tui/src/app/key-help.ts:361-436`, nine `tui.key.*` ids), screens declare their own keys (`packages/cli-plugin/src/tui.ts:70-94`), and a page command's `keys` claim a press too, with a two-key sequence dropped (`:396-407`): the TUI has no prefix state. Neither is configurable — the `tui` section holds `mouse` and `statusItems` only (`packages/runtime-contracts/src/cli-settings.ts:64-76`).

### 1.3 How a person changes one, and what a clash does

Nothing binds a key to a person's wishes today, on either surface: no keybinding setting exists (no key in `packages/runtime-contracts/src/settings.ts:35-150`, `plugins/config/src/registry.ts:109-253` or `plugins/web-preferences/src/builtin.ts:34-186`), and there is no file to edit. The only input preference a person has is `tui.mouse`, and the only command they can attach to a corner is the phone's quick action (VISION 188). A clash is decided for them, never shown: `contributed()` drops a plugin's key (`key-bindings.ts:75-91`), `shortcutClashes` fails a test rather than a save (`views/shortcuts-list.ts:169-201`, `apps/web/test/shortcuts-commands.test.ts`), docklayout's `commandIn` takes the first match (`plugins/docklayout/src/keys.ts:78-100`), and the TUI gives the press to whichever page command claimed it.

### 1.4 The help and cheat sheet

`?` opens `views/shortcuts-component.ts` over `views/shortcuts-list.ts:36-116` (Anywhere, Go to, Composer, Replay, Palette and pickers, Thread list) plus `:126-145` a group per plugin and a `Tabs` group, with a filter that also matches command ids; it reads the catalog once at load, so a listed key runs. The palette prints a row's key (`shortcutFor`, `:155-160`), the chrome prints tips (`key-bindings.ts:124-149`), docklayout prints keys in its menus (`keys.ts:88-115`), and the TUI generates its own help from the same hints its footer uses (`key-help.ts:257-303,438-570`, `f1` or `?`).

### 1.5 Every place that listens for a key on its own

The inventory (`.tmp/shortcuts/2026-12-27/own-listeners.md`, from a read-only grep and read, 54 rows) is six families:

1. **The page's short circuits**, which decide before `WebCommands.key` is asked: `shell-subscriptions.ts:249-299` (Mod+K, Mod+., Escape, `/`, Alt+↑/↓, replay keys), `:322-351` (sequences), `:846-852` (toast undo).
2. **30 document-level Escape and one-letter closers of their own**: `shell/chrome-parts.ts:47-63`, `quick-actions-press.ts:146-153`, `tips.ts:176-196`, `sidebar.ts:43`, `hot-indicator.ts:495`, `slot-reads.ts:30`, `locate-ui.ts:36-39`, `views/context-column-component.ts:331-339`, `views/palette-component.ts:144-148`, `inbox/src/ui/bell.ts:451`, `annotations/src/ui/drafts-view.ts:186`, `annotations/src/ui/surface.ts:185`, `comments/src/ui/message.ts:218`, `inspect/src/ui/inspector.ts:120`, `ai-accounts/src/ui/route-chip.ts:353`, `config/src/ui/settings-sections-part.ts:98`, `agent-loop/src/ui/thread-context.ts:561`, `artifacts/src/ui/render-card.ts:219`, `compositions/src/ui/operations.ts:659`, `skills/src/ui/skills.ts:685`, `triggers/src/ui/automations-card.ts:330`, `secret-stores/src/ui/secrets.ts:621`, `workspace/src/ui/vcs-history.ts:943`, `presence/src/ui/follow-back.ts:107`, `presence/src/ui/present.ts:77`, `presence/src/web/follow-frame.ts:150`, `catch-up/src/ui/bar.ts:152` (`J`), `web-auth/src/web/phone-lock.ts:254`, `packages/web-plugin/src/visibility.ts:89`, `packages/web-plugin/src/reload-quiet.ts:47`.
3. **List keys**: one shared reader covers most lists (`packages/web-plugin/src/list-keys.ts:105-167`, watched at `apps/web/src/web/entry.ts:37`); ~25 components read their own — `threads/src/ui/message-list-component.ts:283-384`, `timeline-component.ts:495`, `thread-edge.ts:298`, `thread-line.ts:368`, `thread-panel-part.ts:502`, `turn-rail-component.ts:187`, `agent-loop/src/ui/message-queue.ts:887`, `artifacts/src/ui/deliverables.ts:1285`, `artifacts/src/ui/media.ts:1242`, `plugin-manager/src/ui/plugin.ts:513` and `discover/shot-gallery.ts:105`, `docklayout/src/ui/view.ts:739` and `rail-popovers.ts:390`, `bubblify/src/ui/apps.ts:239` and `bubbles.ts:637`, `instructions` `:293`, `workspace/src/ui/vcs-history.ts:1182`, `reviews/src/ui/review.ts:1140`, `runs/src/ui/run-chip.ts:176` and `runs.ts:317`, `run-control-component.ts:1125`, `workspace/src/ui/revision-chip.ts:292`, `shell/phone-nav.ts:241` (`menuKeys`), `shell/rail-organize-view.ts:234`, `ai-accounts/src/ui/panel-list.ts:321`, `integration-queue/src/ui/queue.ts:402`.
4. **Field-local Enter and Escape**, a field's own keys rather than shortcuts: ~35 sites — `shell/tab-menu.ts:174`, `rail-organize-view.ts:207`, the inline editors of ai-accounts, participants, plans, portals, evals, goals, launcher, config and plugin-manager save targets, the clone dialog, paired servers, and the composers (`threads/src/ui/composer-component.ts:570`, `composer-editor.ts:240,733-812`, `composer-resize.ts:81`, `find-bar-component.ts:200`, `mention-composer.ts:506`, `agent-loop/src/ui/question-answer.ts:465`); each is listed in the note.
5. **Overlay navigation**: the palette's arrows and Enter (`views/palette-component.ts:1749-1840`), `threads/src/ui/image-zoom.ts:129-266`, the mention and question cards, `branch-map/src/ui/branch-map.ts:857,1072` (its own `PanelKey` table), `branch-map/src/ui/canvas.ts:1060-1122`, `packages/web-plugin/src/ask-card.ts:164` (`1`–`9`), `tab-menu-view.ts:88`.
6. **Five other key tables**: `plugins/docklayout/src/keys.ts:11-58` (18 commands in `Ctrl+Alt+…`, read by physical code, answering `LayoutMessage.Pressed` and not `ShellMessage`, Ctrl+Alt+digit presets at `:109`), `packages/runtime-contracts/src/layout/tab-keys.ts:2-5` (read by the sheet only), a panel-local `Mod+P`/`Mod+F` (`tools-core/src/ui/files.ts:963`), `code-viewer/src/ui/viewer.ts:719` (j/k, n/N, `[`/`]`, `g d`, `g r`), one-letter menus (`packages/web-plugin/src/menu.ts:20,218-238`), `toast.ts:48`, `terminal/src/ui/xterm-view.ts:52`. None of these six is reachable by a rebinding as the code stands; S9 is where they fold in.

## 2. The need, in neutral words

Someone who works on the keyboard all day, in a tool that keeps their projects, tasks and conversations in one window, wants to make the keyboard theirs:

1. Any action the tool exposes, and any short run of actions with the values they need, should answer a key of their own.
2. A key should be one press or two in turn; it should apply everywhere, or in one place only, or even while typing.
3. They choose it by pressing it, in the settings list and from the action's own menu, never by editing a file; a key already taken is named before it is saved, and they choose keep or replace; one key goes back to its factory meaning.
4. The tool's own keys, and the ones the browser or the operating system keeps, are refused with a next step rather than silently swallowed.
5. Decisions stay theirs: a key they press is their act, but a step that destroys or sends still shows what it will do; an assistant may suggest a key, never decide one.
6. On a phone nothing breaks and nothing is lost, though nothing new is reachable without a keyboard.

## 3. What the best software does

| Finding | Who | How I know | Verdict here |
| --- | --- | --- | --- |
| A key maps to one command **with arguments**, plus a condition saying when it applies | VS Code (`keybindings.json`, `args`, `when`) | documented ([keybindings](https://code.visualstudio.com/docs/configure/keybindings), [when clauses](https://code.visualstudio.com/api/references/when-clause-contexts)) | copy: our binding already names a command; add its input and a scope |
| One key runs an ordered list of commands | VS Code `runCommands` | documented (same page); whether it aborts on the first failure is **unknown**, the docs are silent | copy the shape, decide the stop rule ourselves (§4.7) |
| A chord is strokes separated by a space; a prefix waits for its second stroke | VS Code, Zed | documented ([Zed](https://zed.dev/docs/key-bindings)) | copy: `G N` already folds; generalise past `G` |
| Two bindings on one key resolve by scope, deepest wins, then last written wins | Zed | documented (same page) | copy, instead of our "a clash binds nobody" (§4.5, D2) |
| Recording happens in the settings list **and** from the action's own panel | Raycast | documented ([hotkeys](https://manual.raycast.com/command-aliases-and-hotkeys), [action panel](https://manual.raycast.com/action-panel)) | copy both entries: Settings and the palette row |
| A searchable per-command list with the conflicts resolvable, plugin commands included; a recorded key that collides is refused by name and recording goes on | Raycast, Obsidian | documented ([Raycast](https://manual.raycast.com/settings), [Obsidian](https://obsidian.md/help/hotkeys)) | copy: clash before saving, keep recording; our sheet is already this list |
| A `?` sheet listing everything, searchable | Linear, this project | documented ([Linear](https://linear.app/changelog/2021-03-25-keyboard-shortcuts-help)) | keep ours; it becomes the merged table (§4.6) |
| Rebinding in the app's preferences | Linear | **unknown**: only a third-party page says so; Linear's own docs show the `?` sheet | build nothing on it |
| Recording suspends the live table; Escape cancels; Backspace unbinds or drops the last stroke; 4 strokes at most; `none` unbinds; a reset restores all | opencode (read in source) | `packages/app/src/settings/keybinds/machine.ts:1-149` | copy: this is our recorder state machine (§4.6) |
| A command declines a key (a `when`, a `skip`) and the next gets it; a plain key never starts in a text field | opencode | `packages/app/src/shell/commands/keymap.ts:73-162` | copy the decline chain and the text-field rule |
| `mod` resolves to ⌘ or Ctrl; ⌥-typed glyphs (≥, ∂) fall back to the physical key | opencode | `keymap.ts:181-235` | copy: it fixes the non-US layouts `chordOf` misses |
| A stored binding is `id → combo`, migrated when a command id moves | opencode | `settings/model.tsx:253,672-687`, `keybinds/migration.ts:6-37` | copy the idea of migrating a renamed command |
| Some chords cannot be intercepted in a browser tab, only in an installed window | the browser itself | documented ([Chromium 41081444](https://issues.chromium.org/issues/41081444)); our code splits `Ctrl+Alt+W` in a tab from `Mod+W` installed (`layout/tab-keys.ts:2-5`, `docklayout/src/keys.ts:181-199`) | keep the split; the recorder refuses with a next step |
| A shortcut is declared to assistive technology | WAI-ARIA `aria-keyshortcuts` | the attribute we already emit (`key-bindings.ts:145-149`) | keep, and print a person's key through it |

**Skipped.** Raycast's aliases (the palette filters by name already); a JSON file as the only way in (the ask forbids it, rule 11 forbids "edit this JSON"); opencode's `none` string (our list has removal); VS Code's separate keybinding export (ours rides the profile document); Zed's wait for a longer prefix (a two-stroke ceiling makes it moot). **Couldn't check.** Whether VS Code's `runCommands` aborts on the first failure (docs silent); whether Linear really rebinds keys (third-party only); Raycast's conflict wording (inside its app).

## 4. The design, on what we already have

### 4.1 One binding, one list, and the one table that reads it

Four places decide whether a press is a page command — the chord branch of `keyOutcome`, its own `Mod+K` branch above it, `pressedEarly`, and the input `run-command` hands the controller — and all four must read one resolved table — both council seats found the first miss, and the last one in round 2:

- `keyOutcome` (`shell/shell-subscriptions.ts:289-299`) turns a chord into `PressedShortcut` **only when the chord is already in `WebKeys.bindings` or a plugin's claim**, and its own `Mod+K` branch above it (`:249-259`) never consults anything;
- `pressedEarly` (`shell/shell-update.ts:1113-1118`) resolves the page's own two tables while the actions' chunk is still loading, special-cases `Mod+K` at `:1114`, and `run-command.ts:54-57` then hard-codes `input: {}`.

So the design is one function, `WebKeys.resolved(actions, personBindings)`, read by all four, with the person's binding **prepended**: it wins over an action's own `keys` (which `WebCommands.keys` puts first today, `commands.ts:107-116`), over the page's table (`key-bindings.ts:20-39`) and over a plugin's claim (`:56-92`), it keeps its steps' input, and the two `Mod+K` special cases become fallbacks of the resolved table rather than exceptions before it.

The stored value is one person's list, in their order:

```ts
/** What a recorder can name today: `chordOf` emits Mod and/or Alt, optional Shift, and a letter or a digit (`key-bindings.ts:96-104`). */
export const RecordedStroke = Schema.String.check(Schema.isPattern(/^(?:(?:Mod\+)?(?:Alt\+)?(?:Shift\+)?[A-Z0-9])$/u)).check(
  Schema.makeFilter(stroke => (/Mod|Alt/u.test(stroke) ? undefined : 'a recorded key holds Mod or Alt, so typing never triggers it')),
)
/** What may be stored: a recorded stroke, or a page default a person replaces, which may be plain (`?`, `/`, `,`, `.`) or a sequence's second stroke. */
export const KeyStroke = Schema.String.check(Schema.isPattern(/^(?:(?:Mod\+)?(?:Alt\+)?(?:Shift\+)?[A-Z0-9]|[?/.,])$/u))
/** Where a press counts, in the snapshot's own words (`WebWhen`, `ui-control/snapshot.ts:161-176`). */
export const KeyScope = Schema.TaggedUnion({
  Anywhere: {},                     // today's `when: undefined`
  Thread: {},                       // WebWhen.focused
  List: { list: Schema.String },    // a new predicate over `focus` and `items` (§4.2)
  Overlay: { kind: Schema.String }, // WebWhen.open(kind)
})
/** A step is a page command, or an exposed operation with its own input (§4.7). */
export const KeyStep = Schema.TaggedUnion({
  Command: { command: PageCommandId, input: Schema.optionalKey(Schema.Json) },
  Operation: { operation: Schema.String, input: Schema.optionalKey(Schema.Json) },
})
export const KeyBinding = Schema.Struct({
  id: Schema.String,                                                 // stable across an edit, so undo names one row
  keys: Schema.NonEmptyArray(KeyStroke).check(Schema.isMaxLength(2)), // one press, or two in turn
  steps: Schema.NonEmptyArray(KeyStep).check(Schema.isMaxLength(8)),
  scope: KeyScope,
  title: Schema.optionalKey(Schema.String),                          // the words the list shows
})
/** The setting's value: one person's bindings in their order (later wins). Proposals live in their own list (§4.8). */
export const KeyBindingList = Schema.Array(KeyBinding).check(Schema.isMaxLength(200))
```

The setting is `shortcuts.bindings`, declared in the plugin's `personSettings` (`packages/runtime/src/builtin.ts:21-23`, with a `personAsks` sentence at `:88` for the next step), so it travels with the person through `profiles.export`/`profiles.import` (`plugins/config/src/profile-contracts.ts:265,275`) — `config.export` carries installation and project layers only (`plugins/config/src/service.ts:1031-1048`). A person with no profile of their own is refused with the create-and-use hint the config plugin already writes (`service.ts:396-416`), so the Settings row offers that next step instead of failing. Defaults keep living where they live — `key-bindings.ts:20-39` and each plugin's `PageCommand.keys` — and the sheet prints all four origins.

### 4.2 Where a binding applies

The scope is the `when` predicate we already hand `defineUiCommand`, named instead of coded. Two corrections from round 2. `List` is **not** expressible today: `WebWhen.listed` (`snapshot.ts:163`) means any row of that list exists, and `WebWhen.focused` (`:166-167`) matches tabs only, while `focus` is an item, overlay or island id (`packages/ui-control/src/snapshot.ts:35-44`) — so `List` is a new predicate over `focus` and `items`, and it lands with its own test. And a chord already fires inside a text field: the chord branch has no `editable()` guard (`shell-subscriptions.ts:288-299`), unlike the plain-key ones (`:284`). So there is no `Field` scope to invent; the rules are that a plain key never fires in a field, a chord does, and a press that repeats or arrives while the keyboard composes (`event.repeat`, `event.isComposing`) is ignored everywhere (round 2, both seats).

### 4.3 Two keys in turn

`G N` exists, but the fold hard-codes `g`/`G` as its prefix (`key-sequence.ts:44-47`) and reads its second key only when no modifier is held (`:49-54`), so a general first stroke is a rewrite of that rule rather than a flag; the stored value says so with a `RecordedStroke` for the first and a `KeyStroke` for the second. The completion is still sent as `PressedShortcut({ keys: 'K N' })`, so nothing downstream changes, and a first stroke the caret needs is never consumed (`:44-46`). Two strokes that are both prefixes of a longer binding stay out of v1: the ceiling is two (round 2, Astra).

### 4.4 Keyboards, and the keys the browser keeps

`Mod` is the stored spelling and ⌘/Ctrl the printed one (`key-bindings.ts:106-121`), so one binding survives a Mac and a PC, and `aria-keyshortcuts` follows the same resolution (`:145-149`). `reserved` (`:44-53`) splits three ways: **refused** (`Escape`, `Mod+.`, `Mod+Enter`, `Alt+Enter`, `Shift+Enter`, and the browser's own chords, with the next step of an `Alt` chord or the installed window, where `Mod+W` is ours — `layout/tab-keys.ts:2-5`); **diagnostic** (the page's own 12 defaults, still named to a plugin that claims one, because `contributed()` reads the same set — but a person may replace them, which is what Replace promises); and everything else as it is today.

### 4.5 A clash, seen before saving

Resolution is Zed's, not uniqueness: a person's binding beats an action's own key, the page's own default and a plugin's default on the same strokes, the later of the person's own wins, and the narrower scope wins. Two **plugins** claiming one key still bind nobody (architecture rule 3: order is declared, never by load order). Before saving, `shortcuts.check` answers with every holder of those strokes and the recorder offers **Replace** (the page's or a plugin's default is marked replaced and stays in the sheet, struck through; another person binding loses them) or **Keep** (both stay, and the list says which applies where). The sheet's own invariant has to move with it: `shortcutClashes` may model "one scope binds a key twice" as an error only until a person may shadow a default (`views/shortcuts-list.ts:169-201`), so a shadowed row becomes a legal row that prints what it shadows.

### 4.6 Setting one, by pressing it

**Settings › Keyboard shortcuts** lists every row of the merged table with its origin, a record button, a remove, a per-row reset and a "reset all"; recording is opencode's machine (`machine.ts:1-149`) as an XState actor (rule 8) — `idle`/`capturing`, Escape cancels, Backspace drops the last stroke or unbinds, a clash keeps recording, and a row just saved offers `+` for a second stroke (its `capture.extended`). While it captures, the page suspends **every** key listener, not only the table: the flag is read by `keyOutcome`, by the sheet's own `?` listener (`shell/chrome-parts.ts:47-63`) and by docklayout's, so a key pressed into the recorder cannot run the binding it is replacing (round 2, Astra). **A palette row** — "Give it a key…" on a row with a command, or on a focused row's actions — opens the recorder with that step already in it (Raycast's Configure Command), as a page command of its own (`page.shortcuts.bind`, input `{ step }`). The `?` sheet becomes the same data, read-only.

The list field declares `x-kind: 'shortcuts'` (`packages/runtime-contracts/src/settings.ts:164`) and a contributed control draws the recorder in the slot the form already looks up (`setting-controls.ts:9-17`, `packages/web-plugin/src/settings-form/controls.ts:358-395`) — the seam the phone's quick-action picker uses (`apps/web/src/web/views/quick-actions-control.ts:18`). **Back to default** is `config.unset shortcuts.bindings` (`contracts.ts:234-241`), already wired to the form's Reset, plus a per-row remove. No file is ever edited.

### 4.7 A step, a series, and any operation

A `Command` step runs as a palette row does — `runCommand` → `ranCommand` (`shell-update.ts:973-992,1046-1060`), which applies the step's Messages before the next step reads the frame. A series is a fold over that: each step sees the frame the previous left, the first **refusal** stops it, and the toast names the step ("step 2 of 3: Send needs a thread") with the refusal's own `hint` (`packages/ui-control/src/command.ts:46-56`). The refusal is read where it is written: `ranCommand` wraps it as `FinishedPageRun({ error })` (`shell-update.ts:972-985`) and `runPageCommand` is what returns the string (`run-command.ts:28-42`), so the fold reads the message, not the return of the wrapper (round 2, Flash). An effect a step started that fails later reports on its own, so "step 1 succeeded" means the controller accepted it.

An `Operation` step is new, and it is the smallest kind that reaches "any operation with its input". The page can already call an operation itself (`KernelClient.invokeById`, `apps/web/src/web/kernel-client.ts:94-97`), and one page command already carries an operation id with an arbitrary input: `page.palette.capture`'s `{ scope, operation, input }` runs it through `captureItems` (`views/palette-capture.ts:9-20`) and draws what it made — but it needs the palette body mounted (`shell-update.ts:1986-1993`) and answers in the palette. An `Operation` step makes that same call without the palette, so the kernel still applies exposure, grants, policy and `personOnly`, and a destructive operation still needs its opt-in. A stored quick action, by contrast, is a bare `page.<name>` run with `{}` (`shell/quick-actions.ts:15-16`, `run-command.ts:57`), and a saved composition does not exist — `plugins/compositions` arranges contributions, not calls (`plugins/compositions/src/contracts.ts:33-42`). A binding's `steps` **is** the composition the ask asks for.

### 4.8 Safety

**A person's act.** A `Command` step runs with the controller's `{ _tag: 'human' }` caller (`run-command.ts:28-39`); an `Operation` step runs with the page's own token, and `CallerClaim` narrows a call only for a command that names an agent (`packages/transport/src/caller-claim.ts:12-17,57`), so `callerIsPerson` (`packages/kernel/src/invocation.ts:128-131`) is true for a key pressed in the page and false for an agent's call. A send or an approval carries no opt-in field, so the press itself is the only consent there is — which is why those three steps are a person's to bind and never an agent's.

**Only a person writes the bindings.** The list is a field in the plugin's `personSettings` with a `personAsks` sentence (`packages/runtime/src/builtin.ts:21-23`, `:88`), and that mark — not a flag on one operation — holds every path: the guarded store diffs marked keys on every write and refuses (`packages/runtime/src/person-settings.ts:137-175`, wired at `packages/runtime/src/profiles.ts:703-712`), `config.set` refuses first with `ensurePerson` and the person's next step (`plugins/config/src/service.ts:729`), `config.import` refuses the whole import when a marked key moves (`service.ts:1299-1304`), and `config.revert`, `config.undo`, `config.write` and `profiles.import` all end at that store. `shortcuts.set` and `remove` also carry `personOnly` (`packages/runtime-contracts/src/person-only.ts:15-25`). **A proposal is not a binding**: it lives in its own list (`shortcuts.proposals`), which no `person` mark covers, so an agent can write one and no dispatch reads it; a person's Accept is a `set` that copies it into the bindings (round 2, Astra: a proposal inside the marked list could only be written by a person). One gap: `config.schema` publishes no `person` field (`plugins/config/src/contracts.ts:51-79`), so Settings cannot draw the lock yet.

**The confirmation stands.** A step may never store an opt-in value — an operation's `confirm` field or a command's, and `layout.reset`'s own palette row carries `confirm: true` in its input (`shell-actions.ts:2755-2765`), exactly the shape a `Command` step would copy. `shortcuts.set` refuses it (`palette-tools-body.ts:54-59`), and at run time such a step stops the series and opens the form with its input filled; a step that returns a preview changes nothing and says so. **Person steps** (approve, deny, send) may sit on a key — the press is theirs — but a series stops at the first one that needs a decision and never carries a decision forward.

### 4.9 Phone

The list and the sheet draw every binding as text, keys printed for a touch keyboard, and no record button until a hardware keyboard sends its first keydown — then the same recorder works. Nothing is lost on a phone and nothing is added there without a keyboard; the quick-action fan (VISION 188) keeps binding commands, which is not this list.

### 4.10 The operations (plugin `shortcuts`)

`shortcuts.list` (the merged table with origins and where each applies), `shortcuts.check` (`{ keys, scope, exceptId? }` → the holders), `shortcuts.set` (`{ binding, replace? }`, `personOnly`), `shortcuts.remove` and `shortcuts.reset` (`personOnly`), `shortcuts.propose` (`{ binding, note }`, any caller, into `shortcuts.proposals`), and `shortcuts.accept`/`shortcuts.refuse` on a proposal (`personOnly`). An agent can therefore do everything a person can except the last press, and one press per binding is the explicit permission the owner's rule of 2026-12-26 asks for. Each is exposed on every channel from its one declaration (golden rule 3), so `notre shortcuts set …` exists too; the setting stays a setting and no file is the way in.

### 4.11 What is reused, not rebuilt

`WebCommands.keys`/`key` and the whole dispatch chain; `keyOutcome`, `key-sequence.ts`, `PressedShortcut`, `pressedKey`, `ranCommand`; the controller and its refusals; `KernelClient.invokeById` and the palette's tool form; the sheet and its two tests; the palette's row binding and key column; `defineUiCommand`'s `when`; the config plugin's schema, scopes, history, undo, export and Reset; the `personSettings` mark, its guarded store and its `personAsks`; `x-kind` setting controls; the approved-setting path if a standing permission ever lands; `device-store`; the TUI's controller and generated help; `aria-keyshortcuts`.

### 4.12 Slices, one day each, each safe when it lands alone

1. **S1 — one key of your own, from Settings.** The contract (`Command` steps, no input), the setting in `personSettings`, `list/set/remove`, `WebKeys.resolved` read by all four dispatch sites with the person first, the two `Mod+K` special cases folded into it, a Settings list whose record button captures a `RecordedStroke` for a command id, a clash refused by name (Replace comes in S2), the press rules of §4.2 (no repeat, no composing, a plain key never in a field), a recorder that suspends every listener, and the safety this needs alone: the person-only write on every config path with one test each, the no-profile next step, and the opt-in refusal for a command's input plus the run-time stop. No input, no sequences, no scopes, no `Operation` step.
2. **S2 — a clash you can settle, and the list everywhere.** Replace and Keep, per-row and total reset, `propose` with the Accept a person presses, the shadowed row in `shortcutClashes`, and the `?` sheet and palette key column reading the resolved table.
3. **S3 — from the palette.** `page.shortcuts.bind` on a palette row and on a focused row's actions.
4. **S4 — two keys in turn.** The fold's prefix rule generalised (a rewrite of `key-sequence.ts:36-56`), recorded with `+`.
5. **S5 — a series.** Ordered steps, stopping at the refusal read from `FinishedPageRun`.
6. **S6 — any operation, with its input.** The `Operation` step kind through the page's own kernel call, its refusals, and a destructive step stopping at its form.
7. **S7 — scopes.** `Thread`, `List` (a new predicate over `focus` and `items`) and `Overlay`, with the list saying where each binding applies; the order itself landed in S1.
8. **S8 — the same list in the TUI.** `shortcuts.list` read by its key table and generated help, recorded in the TUI's own grammar on its own screen; a web-only key says so.
9. **S9 — one key table.** Fold docklayout's 18, the tab keys, the panel-local keys and the code viewer's j/k into declared defaults (`origin: 'plugin'`); field-local keys stay as they are.

## 5. The open decisions (my recommendation, then why)

1. **Where a person's shortcuts are kept.** The profile layer of a field in the plugin's `personSettings`, so they travel with the person and serve both surfaces. Why: the mark, the guarded store and `profiles.export` already exist; `config.export` would need widening first (`service.ts:1031-1048`), and a browser-only store is lost on a new device. Round 2 adds the next step for a person with no profile (`service.ts:396-416`). A per-device override waits for someone who shares one profile across a Mac and a PC.
2. **Two bindings on one key: refuse, or order.** Order them — a person's binding, then an action's own `keys`, then the page's default, then a plugin's — later wins, narrower scope wins, while two *plugins* claiming one key still bind nobody. Why: today's "a clash binds nobody" silently disables a key a plugin shipped, and a person who cannot replace `Mod+K` has not remapped anything.
3. **Where a series runs.** In the page, step by step on the frame, stopping at the first refusal read from `FinishedPageRun`. Why: a durable job could be started by an agent and would run a person's steps with nobody there; the refusal already says what to do next, and an effect's later failure reports itself.
4. **How far a stored step may fix its input.** S1 stores no input at all; fixed inputs arrive with the slices that need them, and then any field except an opt-in, a secret reference or unsent words, with a `destructive` operation refused by its own flag as well as by its opt-in field. Why: a key must not become a way past a confirmation, and an id that stopped existing must refuse rather than guess.
5. **Whether the TUI shares the list in the first version.** Share the storage from S8, but record in each surface's own grammar, since a terminal cannot press ⌘. Why: one list read twice beats two that disagree, and the grammars differ (`ctrl+`, no ⌘).
6. **Whether an agent may set a shortcut.** Proposing is always open, into a list of its own, and a person applies one with a single press of Accept; approve, deny and send stay out of an agent's reach. Why: the owner's rule of 2026-12-26 asks for parity with an explicit permission where needed, and one press is an explicit permission; `personSettings`' refusal decides on the caller's kind alone and `ApprovedSetting` covers exactly one write (`person-settings.ts:85-95,146-152`), so a standing permission needs a seam of its own and is deferred.

## 6. What would prove it

A test per slice, read off the same data the surface draws: the sheet's rows and the resolved table agree (today's `shortcuts-commands.test.ts` pattern); a person's key reaches dispatch through all three sites and carries its steps' input; a clash is refused by name in S1 and offers Replace and Keep in S2; a series stops at its first refusal and names the step; an `Operation` step naming a `personOnly` operation runs from a key and is refused to an agent's claim; the opt-in rule refuses `layout.reset` with `confirm: true` **and** a `Command` step carrying it, and a destructive step stops at its form at run time; the setting survives `profiles.export`/`import` and `config.unset` brings the defaults back. The person check earns one test per write path — `config.set`, `config.write`, `config.import`, `config.revert`, `config.undo`, `profiles.import`, each refused for an agent's claim and accepted for the page (S1); an agent's `propose` reaching a person's Accept while its `set` stays refused (S2) — plus one visual review of the Settings list and the recorder at 1280 and 390 (baseline rule 16).

## 7. Council (2026-12-27, two rounds)

Two seats through their official CLIs, both read-only with access to this checkout; no Claude Opus seat — the Claude accounts are nearly empty until 19:00, so that seat is **missing** and the owner arranges it. Rounds in `.tmp/shortcuts/2026-12-27/council/round{1,2}/`, `council:check` green on both.

| Seat | Route | Round 1 | Round 2 |
| --- | --- | --- | --- |
| GPT Astra | `codex exec`, account `codex`, medium | 6/10 | 7/10 |
| DeepSeek Flash | `vibe`, account `vibe-cli-1`, high | 6/10 | 7/10 |
| Claude Opus | **missing** (nearly empty until 19:00) | no score | no score |

**Round 1, folded.** Both seats found the dispatch miss (the chord check and the early path never read a stored binding, and the early path drops its input), the `personOnly`/agent contradiction, `reserved` contradicting Replace, and an opt-in able to ride a command's own input. Astra added that `config.export` carries no profile layer, that `List` was presence not focus, that a fold proves acceptance not completion, and that a second stroke cannot carry a modifier; Flash added that my grammar was wider than the recorder and the dispatcher, that the fold's prefix is hard-coded, and three stale line numbers.

**Round 2, folded.** Flash: `chordOf` also emits `Mod+Alt`, so the grammar needed a recorded form and a stored form (§4.1); an action's own `keys` is a fourth origin, and both `Mod+K` special cases must fold into the resolved table (§4.1); dropping the page's 12 from `reserved` would silence `contributed()`'s diagnostic, so it splits three ways (§4.4); a chord already fires inside a field, so `Field` was a scope I invented that already exists as a rule (§4.2); the marked setting is the builtin's `personSettings`, not a runtime setting row (§4.8); the fold must read `FinishedPageRun`'s error (§4.7); `input: {}` is `run-command.ts:57`. Astra: a press that repeats or composes must be ignored, and a chord bound to send would otherwise fire mid-typing (§4.2, S1); the recorder must suspend every listener, not just the table (§4.6); a person with no profile is refused, so the row offers the create-and-use step (§4.1); and a proposal cannot live in the person-marked list, because only a person could write it — hence `shortcuts.proposals` (§4.8, §4.10).

**Declined.** "Proposals only, never a set" is answered by one-press Accept instead, because the owner asked for parity with an explicit permission and one press is one; "restrict S1 to eligible commands" and "narrow S1 to ids and enumerated values" become "S1 stores no input at all" (§5.4), not an allow-list that would need a policy table this plan does not justify; "await each action's completion" is declined — the page has no completion signal to await, and inventing one is a bigger contract than a keybinding.

**Between the seats.** They split on decision 2 in round 1 (Astra wanted prefix conflicts inside the order; Flash wanted two plugins claiming one key to keep binding nobody) — §4.5 takes both, and S4 carries the prefix work. Both round-2 answers name S1 as still needing the press rules and the cold-dispatch proof before it lands; both are in S1 now.
