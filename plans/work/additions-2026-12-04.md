# What to add: slots, seams, plugins, features (owner r16, 2026-12-04)

Status: plan, read on `main@origin` `rwlxuroz`. Owner ask: "more slots we should have? more plugins? more features?"
Read-only pass, no product code. Each row below is **new**: it is not in
[plugin-ui-kit-and-slots](plugin-ui-kit-and-slots.md) (slot catalog, kit parts, slot host, `when`, diagnostics),
[ownership-round-2](ownership-round-2.md) (core code to plugins, REPL/TUI `ComposerCommand` reader),
[web-load-and-fetch](web-load-and-fetch.md), [web-polish-phase](web-polish-phase.md) (PP3 `SettingControl`, PP8 `thread-ui`,
PP11 HTML cards) or [dsh-gap-2026-12-04](../../docs/research/dsh-gap-2026-12-04.md) (terminal, viewed files, file viewer, open in app, titles,
PR browser). Those are cited where a row here builds on them. The brief names `any-plugin-off.md`; no such plan exists.

Sources: `packages/runtime-contracts/src/ui.ts`, `apps/web/src/web/**`, `apps/tui/src/app/**`, `plugins/*/src`; references
`~/.references/opencode/packages/plugin/src/gui/registries.ts` (opencode's GUI plugin API: 13 registries),
`~/.references/t3code/apps/web/src/projectScripts.ts`, VS Code contribution points (menus, keybindings, themes).

## 1. Findings

| # | Finding | Evidence | Reference |
| --- | --- | --- | --- |
| F1 | **Seven contribution kinds, no menu, key, link, code-block, theme or status-text kind.** `UiContribution` is `PanelKind`, `SlotItem`, `SettingsSection`, `ToolView`, `ComposerCommand`, `MentionSource`, `PageCommand`. | `packages/runtime-contracts/src/ui.ts:274-472` | opencode `registries.ts:953-1101`: `Command` (with `bind`), `MenuItem`, `Panel`, `SettingsPage`, `LinkHandler`, `TitlebarItem`, `ComposerPill`, `CodeBlock`, `CodeBlockAction`, `Slot`, `Style`, `Theme` |
| F2 | **Every context menu is hard-coded.** A plugin cannot add "Add to backlog", "Share", "Open in app", "Move to space" to a tab, a thread row, a message or a changed file. | tab menu: `apps/web/src/web/shell/tab-menu-view.ts:60-120` (≈25 fixed entries); thread row: `plugins/threads/src/ui/thread-list.ts:1159-1190` (15 fixed); a message has Copy only (`apps/web/src/web/views/timeline-component.ts:1134`) beside the `timeline.message.meta` island slot | opencode `MenuItem` (`registries.ts:103-167`: session panel, server row); VS Code `menus` (`view/item/context`, `editor/title/context`) |
| F3 | **A file path in an answer is dead text.** `linkTarget` returns `Path` for a relative link and the view keeps it "as inert code until the shell has a file view". Nothing can claim it. | `apps/web/src/web/markdown-blocks.ts:285-303` | opencode `LinkHandler` (`registries.ts:554-600`: `match`, `open`, `exists`, `priority`) |
| F4 | **Code blocks are core.** Mermaid is a hard-coded branch of the markdown view; a block offers Copy only; no slot renders a language or adds a button. | `apps/web/src/web/views/markdown-view.ts:182-194` (bar, Copy), `:245-252` (mermaid) | opencode `CodeBlock` (render by language) + `CodeBlockAction` ("Run in terminal" for `sh`, `registries.ts:736-786`) |
| F5 | **A plugin's page command cannot carry a key.** The 14 bindings are one static list; `PageCommand` has no key field. Remapping is DEFERRED (`plans/31-deferred.md:412`); a plugin's *default* key is not. | `apps/web/src/web/views/shortcuts-list.ts:31-74`; `ui.ts:450-471` | opencode `Command.bind` + Settings › Shortcuts lists it (`registries.ts:29-60`); VS Code `keybindings` |
| F6 | **Only thread panels have header slots.** `thread.header.{lead,actions}` exist; a plugin cannot put an action on Review, Processes or Backlog headers (`PanelParts.header` draws no slot). | `ui.ts:48-50` (catalog); `packages/web-plugin/src/panel.ts` (`header`, no `slotItems` call) | opencode `session.panel.end` slot (`registries.ts:880-918`) |
| F7 | **The TUI has nine regions and none takes a contribution.** Each is `core:<suffix>` "until the TUI has a contribution source"; only whole screens are contributable. | `apps/tui/src/app/regions.ts:8-21` | opencode `tui` plugin dir; golden rule 1 (every TUI region is a slot) |
| F8 | **Slots are used, but core still fills most regions.** 19 slots have a plugin filler (`statusbar.items` 6, `shell.rail-foot` 5, `thread.header.actions` 4, `thread.composer.dock` 4, `timeline.tool.meta` 3, the rest 1–2); 50 `core:` items remain in `shell/regions.ts` (19) and `thread/thread-regions.ts` (31). Ownership W1–W8 and PP8(b) move them: not repeated here. | `grep -rhoE "slot: '…'" plugins/*/src`; `grep -c core:` | — |
| F9 | **No project run actions.** `processes.start` is named and idempotent ("dev server, watcher") and workspaces run setup commands on create, but a project cannot declare "Dev", "Test", "Storybook" buttons with a key and a preview URL. | `plugins/processes/src/contracts.ts:152`; `plugins/workspace-jj/src/contracts.ts:241` | t3code `ProjectScript` (`name`, `command`, `icon`, `runOnWorktreeCreate`, `previewUrl`, `autoOpenPreview`, keybinding) |
| F10 | **Themes are core.** The theme part knows modes and accents; no plugin can ship a palette. Low daily value. | `apps/web/src/web/views/theme-facts.ts:10-21` | opencode `Theme` (`registries.ts:866-878`: seed colors per light/dark); VS Code `themes` |

## 2. Ranked additions

Value = owner's daily use or a plugin author's reach. Cost: S ≤ 1 day, M 2–3 days. "Plugin" = who ships it.

| Rank | Slice | Value | Cost | Kind | Builds on |
| --- | --- | --- | --- | --- | --- |
| 1 | A1 `MenuItem` contribution (tab, thread row, message, file) | high | M | seam (contracts + 4 hosts) | — |
| 2 | A2 `PathOpener`: file paths in answers open | high | S | seam + first opener in `host-open` plugin | dsh-gap rows 4, 5 |
| 3 | A3 Plugin default keys on `PageCommand` | high | S | seam | `web-keyboard-and-navigation` F10 |
| 4 | A4 `project-scripts` plugin (t3code run actions) | med-high | M | **new plugin** | A3, `processes` |
| 5 | A5 `panel.header.actions:<kind>` slot family | med | S | slot | kit S4 host |
| 6 | A6 Code blocks: `markdown.code:<lang>` slot + `CodeBlockAction`; mermaid to a `diagrams` plugin | med | M | slot + seam + **new plugin** | — |
| 7 | A7 Data `StatusItem` drawn by web, TUI and `mao status` | med | M | seam (channel parity) | ownership T5 |
| 8 | A8 `Theme` contribution | low | M | seam + `themes` plugin | — |

Not proposed: a `SettingControl` kind (PP3, open), slot `when` (kit S7), ComposerCommand in REPL/TUI (ownership S3),
Claude Code statusline command and vim mode (`plans/11-feature-gap.md` G39, low).

## 3. Slices

Every slice: own jj workspace from `main@origin`; read `AGENTS.md`, `apps/web/DESIGN.md`, `briefs/00-rules.md`; gates
per rule 6; new op or built-in → pinned lists per rule 8; desktop 1280 + phone 390 screenshots under
`apps/web/artifacts/additions/<slice>/`, looked at; multi-file vitest on cachyos (`remote-test.sh`). Add each new
contribution kind to `docs/guide/plugin-author.md` and, for a slot, to `slotCatalog` (`slot-catalog.test.ts` enforces it).

### A1. `MenuItem` contribution
Borrowed: VS Code `menus` (menu id + `group@order` + `when`), opencode `MenuItem`. Data only, so the TUI and an agent read
what each entry does (golden rule 12).
1. `ui.ts`: add `Schema.TaggedStruct('MenuItem', { plugin, id, menu: Literals(['tab','thread.row','message','file']),
   title, icon?, group?: Literals(['open','copy','move','plugin']) (default 'plugin'), rank?, command: page id pattern
   (as `CommandSource`), input: JsonObject, needsThread? })`. Input templates: `{threadId}`, `{messageId}`, `{text}` (a message's
   first 500 characters), `{path}`, `{panel}` — the host substitutes those its menu has, and drops an entry whose template names one it lacks.
2. One reader `packages/web-plugin/src/menu-items.ts`: `menuItems({ menu, facts })` → entries with `value: 'plugin:<id>'`,
   sorted by group then rank then id; running one dispatches the page command through the existing page-command path.
3. Hosts, one revision each: `apps/web/src/web/shell/tab-menu-view.ts` (after Copy, before Close), the row menu in
   `plugins/threads/src/ui/thread-list.ts:1159-1190` (in More), a message `⋯` beside Copy in `timeline-component.ts:1134`
   (only when an item exists), the file rows of `plugins/reviews/src/ui/*` and `plugins/artifacts/src/ui/*`.
4. First filler to prove it: backlog `Add to backlog` on `message`. Backlog has no page command today (only the
   `backlog.create` op): add `page.backlog.fromMessage` (a `PageCommand` whose `run` is `Operation backlog.create` with
   `{ title: '{text}', threadId: '{threadId}' }`, `authority: 'human'`), then the `MenuItem` naming it.
Red first: `packages/runtime-contracts/test/runtime-contracts.test.ts` decodes a `MenuItem` and refuses `command: 'x'`;
`apps/web/test/shell-regions.effect.test.ts` case "a contributed tab menu entry draws and runs its page command";
`plugins/threads/test/thread-list.effect.test.ts` case for the row menu. Proof: screenshots of the tab and row menus.

### A2. `PathOpener`: file paths in answers open
Borrowed: opencode `LinkHandler` (`match` by data instead of a function, highest `priority` wins, `exists` stays out:
no file probe per rendered path).
1. `ui.ts`: `TaggedStruct('PathOpener', { plugin, id, title, command: page id, input: JsonObject ({path}, {threadId},
   {line}), extensions?: Array<string>, priority?: Number })`.
2. `apps/web/src/web/markdown-blocks.ts:285-303`: keep `Path`; `markdown-view.ts` draws a `Path` link as a button when an
   opener matches (extension or none = any), running the winner; ⌥/long-press offers the others as a menu (A1 `file`
   menu). With no opener it stays inert code (today's behaviour, any-plugin-off).
3. `path:line` (`src/a.ts:42`) parses into `{line}`.
4. First opener: new `plugins/host-open` (dsh-gap row 5): op `host.open { path, line?, app: 'default'|'vscode'|'zed'|'finder' }`,
   loopback/owner only, refuses on a remote server with the hint "open it on the server's machine"; spawns through
   `effect/process`. Later the file viewer (dsh-gap row 4) registers a higher-priority opener.
Red first: `apps/web/test/markdown-view.effect.test.ts` "a relative link becomes a button when an opener claims its
extension" (fails: inert code today); `plugins/host-open/test/host-open.test.ts` refuses a non-loopback caller.

### A3. Plugin default keys on `PageCommand`
Borrowed: opencode `Command.bind` + Settings › Shortcuts lists it; VS Code `keybindings` contribution. Remapping stays
DEFERRED (`plans/31-deferred.md:412`).
1. `ui.ts` `PageCommand`: `keys?: Array<NonEmptyString>` in the shell grammar (`Mod+Shift+D`; a space = sequence).
2. The shell's binder (`apps/web/src/web/shell/shell-subscriptions.ts`, `key-sequence.ts`) registers contributed keys
   after its own; a clash with a shell key or another plugin's is dropped and reported by `shortcutClashes`
   (`shortcuts-list.ts:94`), never wins by load order (architecture rule 3).
3. The `?` sheet (`views/shortcuts-component.ts`) adds a group per plugin; the palette row shows the key.
Red first: `apps/web/test/shortcuts-commands.test.ts` "a plugin page command's key runs it and is listed"; a clash case.

### A4. `project-scripts` plugin
Borrowed: t3code `ProjectScript`; DSH background jobs. Off by default is not needed (spends nothing), but the list is
empty until a project declares one.
1. New `plugins/project-scripts`: config Schema per project `scripts: Array<{ id, name, command, icon?, keys?,
   onWorkspaceCreate?: boolean, previewUrl?: string }>` (settings form from PP3), stored with the project.
2. Ops: `projectScripts.list { project }` (query), `projectScripts.run { project, id, threadId? }` → `processes.start`
   with name `script:<project>:<id>` (idempotent; output in `processes.logs`), opens `previewUrl` in the agent-browser
   panel when set. `onWorkspaceCreate` contributes a `finalize` on the workspace create op.
3. UI: a `thread.header.actions` item (▶ menu of the project's scripts, running ones with a dot and Stop), a
   `PageCommand` with `rows` over `projectScripts.list` (palette "Run Dev"), keys via A3. Exposed on every channel
   (`mao scripts run dev`).
Red first: `plugins/project-scripts/test/scripts.test.ts` (real `processes` supervisor fixture: run twice → one process);
scene test of the header menu. Proof: CLI recording + screenshots.

### A5. `panel.header.actions:<kind>`
1. `PanelParts.header` (`packages/web-plugin/src/panel.ts`) takes the panel's kind and params and draws
   `slotItems(h, { slot: 'panel.header.actions:' + kind, params })` at its end (the threads plugin already hosts slots
   this way, `thread-list.ts:1815`). Fold past three items into ⋯ (kit S7 policy when it lands).
2. `slotCatalog` gains the family; params = the kind's declared `params`.
Red first: `packages/web-plugin/test/panel.effect.test.ts` "a header draws an item contributed for its kind and none for
another kind". First filler: `host-open` "Open folder" on `processes`.

### A6. Code blocks as slots; mermaid to a plugin
1. Slot family `markdown.code:<language>` (params `{ threadId, language, text }`): an item replaces the highlighted code;
   unclaimed → today's code. `CodeBlockAction` kind: `{ plugin, id, title, icon, languages, command, input ({text},
   {language}, {threadId}), rank }` → a button before Copy, shown once the fence closes.
2. Move the mermaid branch (`markdown-view.ts:245-252`, its frame in `markdown-blocks.ts:305+`) into new
   `plugins/diagrams` as the `markdown.code:mermaid` item. Measure the page bundle before/after.
3. First action: `sh`/`bash` "Run in terminal" when the terminal plugin (dsh-gap DECIDED) lands; until then "Send to
   composer as a `!` command" if that page command exists.
Red first: move `apps/web/test/markdown-mermaid.test.ts` expectations to a test that disables `diagrams` and sees plain
code (fails today: mermaid is core). Proof: `markdown-mermaid.system.test.ts` green with the plugin on.

### A7. Data `StatusItem`, one declaration for web, TUI and CLI
1. `ui.ts`: `TaggedStruct('StatusItem', { plugin, id, title, query: PanelBadge-shaped { operation, input, field, watch? },
   label: Array<template>, tone?, command? })` — text from a query, no island.
2. Web draws it in `statusbar.items`; TUI `tui.status` (`apps/tui/src/app/view.ts`) draws `label` after its own; `mao
   status` prints it. First conversion: keep-awake (`plugins/keep-awake/src/ui/chip.ts`, its island draws `h.span([])`
   when idle, kit §1.1.6).
Red first: `apps/tui/test/status-affordances.test.ts` "a contributed status item draws its label" (fails: no source).

### A8. `Theme` contribution (low)
`TaggedStruct('Theme', { plugin, id, name, light, dark: Record<token, color> })` over the YumCSS tokens; the theme picker
(`views/theme-component.ts`) lists them; a `themes` plugin ships two (DSH dark, Solarized). Red first:
`apps/web/test/theme*.effect.test.ts` "a contributed theme is listed and applied". Do last.

## 4. Order and parallelism

A3 and A5 are S and disjoint: run first, in parallel. A1 next (touches `tab-menu-view.ts`, `thread-list.ts`,
`timeline-component.ts`; not in parallel with PP8(b), which moves `timeline-component.ts`). A2 after A1 (its alternate
openers use A1's `file` menu). A4 after A3. A6 and A7 any time after A1 lands (`ui.ts` conflicts otherwise: one
contracts edit at a time). A8 last.

## 5. Progress (2026-12-06)

Resume here: A5 (`panel.header.actions:<kind>`), then A8 (themes, low); A1–A4, A6 and A7 landed on the stack below
([research](../../docs/research/menus-openers-keys-scripts-2026-12-06.md)).

| Slice | Status | What landed | Left (plans/31-deferred.md) |
| --- | --- | --- | --- |
| A1 `MenuItem` | DECIDED, landed | the kind (menu, title, icon, group, rank, page command, `{fact}` templates checked against the menu's facts); one reader `@maocode/web-plugin/menu-items`; hosts: tab menu and the thread's ⋯, thread row (own group before More, not inside it: Linear's grouped sections), message ⋯ (shown only with an entry), Review file row ⋯ and right click; fillers: thread-notify Subscriptions… (was `PageCommand.menu`, now removed), backlog Add to backlog (`page.backlog.add`), host-open Open in editor on a file | the artifacts file rows, the TUI reading menus, the composer `+` and the rail as menus (owner question 1) |
| A2 `PathOpener` | DECIDED, landed | the kind (page command, `{path}` `{line}` `{threadId}`, extensions, priority); `:42` and `#L42` read; the timeline draws the winning opener as a button, else code; `host.open` takes no editor (the preferred one, else the first found); host-open is the first opener (`page.hostopen.path`) | ⌥/long-press offering the other openers; a bare `src/a.ts:12` code span outside a link; the file viewer's higher-priority opener (dsh-gap row 4) |
| A3 plugin keys | DECIDED, landed | `PageCommand.keys` (a Mod/Alt chord read from the physical key, or `G X`, at most two); answered after the shell's; the `?` sheet groups them per plugin and lists a dropped key; the palette row prints it; a reserved key (the page's, the composer's, the browser's everyday chords) or a key two plugins claim binds nobody | remapping (already deferred); no first-party command declares a key yet |
| A6 code blocks | DECIDED, landed | `CodeBlockAction` (languages, page command, `{text}` `{language}` `{threadId}`, rank) drawn before Copy by the timeline; the `markdown.code:<language>` slot drawn by the shared renderer (timeline, backlog, anatomy) in the code's place, the code kept hidden for Copy, both only once the fence closes; terminal's Run in terminal on `sh`/`bash`/`shell`/`zsh`/`fish` (`page.terminal.run`: a new terminal panel on the thread types the block once its prompt is up, then clears it from its params); Mermaid moved to the new `diagrams` built-in (on by default, carries the frame and `pele`); the plugin manager's anatomy diagram is a mermaid fence through the same renderer | running in a terminal already open; actions outside the timeline; the TUI's code blocks; a CSV renderer; the artifacts card's own `text/vnd.mermaid` renderer (jsDelivr build) still separate from `diagrams` |
| A7 `StatusItem` | DECIDED, landed | the kind (query as `PanelBadge` reads it, `{count}`/`{path}` label templates, tone, page command, rank, hidden by default) and one reader `@maocode/runtime-contracts/status-items` (`StatusItems.text` / `.read`, no kernel import); the web registers each in `statusbar.items` with one generic chip (badges and items share `@maocode/web-plugin/query-answers`); the TUI status line and `mao status` (Activity, `--json` `statusItems`) draw the same texts; first conversion: watchtower's chip (`watchtower.diff` answers `newCommits`) | a press on a TUI item; keep-awake (its popover names the holders) and host-monitor (meters, byte formats) stay islands; a `watch` with its own input |
| A4 `project-scripts` | DECIDED, landed | new built-in, on by default, spends nothing: `projectScripts.list` / `.run` / `.stop` (a run is `processes.start` named `script:<id>`, idempotent), the header ▶ menu (running dot, Stop), palette Run rows, `mao scripts …`; scripts are the plugin's settings, installation or trusted project (`.maocode/`): owner question 2 answered by the config layers that already exist | a key per script, run on workspace create, one list per project on a server serving several |

## 6. Owner decisions

1. A1: are the four menus (tab, thread row, message, file) the right first set, or also the composer `+` and the rail?
2. A4: project scripts live in project config (shared with the repo, `.maocode/`) or per installation?
3. DECIDED 2026-12-04 (round 16, item 5): move mermaid out of core into a `diagrams` plugin, on by default; with it off a
   mermaid fence is plain code, and the plugin manager's anatomy card degrades the same way. Landed with A6.
