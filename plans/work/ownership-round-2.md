# Ownership round 2: server and every client

Owner (round 15, item 2): nothing in core, the kernel or a built-in shell should be something that belongs in a plugin, on
the server and in every client (CLI `apps/cli`, MCP `plugins/mcp`, TUI `apps/tui`, web `apps/web`).

**Status: DECIDED** for the inventory (read on `main@origin` `ronulxwm`, 2026-12-04); **CANDIDATE** for each slice.
Continues [web-ui-ownership-audit.md](web-ui-ownership-audit.md) (web, §0 holds what is left there),
[the god-plugin ranking](../../tooling/composition/README.md#god-plugins) (god plugins) and `tooling/composition` (the CLI/runtime import
boundary). PP8 in [web-polish-phase.md](web-polish-phase.md) already owns the thread list, new-thread page and `thread`
panel kind; this plan does not repeat it.

What counts: domain logic or a feature (it would make sense to turn off, replace or ship from a third party). What does
not: composition (boot, distribution, loaders), transport, layout, command dispatch, the plugin host, trust, the kernel's
security primitives (approval grants, delegation chain).

## 1. Findings

"Blocks" = a plugin cannot replace or remove it today without editing core. Cost: S < 1 day, M 1–2 days, L more.

### Server: `packages/runtime`, `packages/kernel`

| # | what | evidence | owner | cost | blocks |
| --- | --- | --- | --- | --- | --- |
| R1 | Installation backup and restore is a whole feature (archive, manifest, staged restore, `backup.*` ops, plugin `backup`) inside the runtime; its web island is core too. | `packages/runtime/src/backup.ts:8-190`, `backup-archive.ts`, `backup-contracts.ts:6-90` (3 ops), `backup-plugin.ts:64`; `apps/web/src/web/effect-ui/islands.ts:46-50` | new `plugins/backup` | M | yes: a different backup (restic, R2) cannot replace it without editing runtime |
| R2 | Doctor checks of other plugins' domains are written in the runtime: AI accounts signed in, toolchain floors, model, network probe. The doctor frame is core; the checks are not. | `packages/runtime/src/doctor-plugin.ts:76` (`AccountsView`), `:297-326` (accounts), `:420` (`Toolchain.read`), `:51-54` (network) | ai-accounts (accounts), models (model), a `toolchain` plugin (R3) | M | partly: a plugin can add a check through `health.list`, but cannot drop or replace these |
| R3 | Project toolchain floors and install recipes (nix, brew, corepack, fnm, cargo, apt, dnf, pacman, winget) live in the runtime. | `packages/runtime/src/toolchain.ts` (438 lines), `toolchain-fix.ts:47-198` (`recipeTable`) | new `plugins/toolchain` (or `project-checks`) | M | yes: a recipe or package manager needs a runtime edit |
| R4 | The `secrets` plugin (catalog, uses, problems) is defined in the runtime and reads ai-accounts' account view by operation. | `packages/runtime/src/secrets-catalog.ts:76-121`, `:233` (`definePlugin({ id: 'secrets' })`) | `plugins/secret-stores` (already holds the backends) | S | yes |
| R5 | Notification audiences are resolved by a hard-coded list of two plugins' operations. | `packages/runtime/src/notification-audience.ts:16` (`'members.notificationAudience', 'team.notificationAudience'`) | members / team, through a contributed resolver (observe or `impl` slot) | S | yes: a third roster plugin cannot add an audience |
| R6 | Owner-only operations are a hard-coded list of other plugins' ids. | `packages/runtime/src/owner-token.ts:113` (`approvals.getMode`, `approvals.setMode`, `profiles.create`) | each op declares it (an `ownerOnly` field next to `readOnly`) | S | yes: a plugin cannot mark its own op owner-only |
| R7 | `runs.elsewhere` probes are built in the runtime. **Keep**: the comment at `builtins.ts:505-515` is right, the paired servers' tokens are the composition's credential. | `packages/runtime/src/elsewhere-server.ts`, `builtins.ts:505` | — | — | no |
| R8 | Activity's `plugin` kind is contributed by the runtime. **Keep**: the plugin host is runtime-owned (`activity-builtin.ts:85-93`). | — | — | — | no |
| K1 | Kernel hints name plugin operations (`runs.approve`, `approvals.setMode`, `plugins.revert`, `tools.list`). Text only; dispatch does not depend on them. **Keep**, low. | `packages/kernel/src/hints.ts:7-20` | — | — | no |
| K2 | The kernel ships the core vocabulary (`thread` scope, `agent` participant kind). **Keep**: data the runtime registers, documented as such (`vocabulary.ts:3-7`). | `packages/kernel/src/vocabulary.ts` | — | — | no |

### The exposure catalog: `plugins/mcp`

| # | what | evidence | owner | cost | blocks |
| --- | --- | --- | --- | --- | --- |
| M1 | **The every-channel exposure of ~55 plugins lives in the MCP plugin.** `harness-exposures.ts` classifies 307 operations of other plugins (Tool or Internal, CLI arguments, `render` templates): `runs.*` 29, `threads.*` 18, `accounts.*` 16, `vcs.*` 15, `workspaces.*` 14, `inbox.*` 13… and `tools.exposed`, the registry every channel reads (agent tools, `notre` commands, palette, MCP), is an mcp operation. | `plugins/mcp/src/harness-exposures.ts:1-46` (2,158 lines), `plugin.ts:258-262`, `contracts.ts:51`; consumers `plugins/agent-loop/src/turn.ts`, `apps/cli/src/exposed/manifest.ts:212,222`, `tooling/plugin-contracts/generate.ts:92` | each operation's plugin, through the `exposeTools` it already uses (70 plugins do); `tools.exposed` to a neutral contract (`runtime-contracts/exposure`) | L (mechanical, one batch per plugin group) | **yes**: a replacement `threads` plugin gets no tools, commands or palette rows unless mcp lists its ids; turning mcp off (MCP endpoint unwanted) takes every catalog entry with it ⚠ read from `plugin.ts:258`, not run |
| M2 | MCP's default core surface names other plugins' operations. **Keep** as defaults, but make it a setting. | `plugins/mcp/src/surface.ts:20-29` | mcp setting `mcp.surface.core` | S | no |

### CLI: `apps/cli/src`

| # | what | evidence | owner | cost | blocks |
| --- | --- | --- | --- | --- | --- |
| C1 | The REPL hard-codes ~25 slash commands over 8 plugins (`/inbox`, `/usage`, `/rewind`, `/fork`, `/handoff`, `/compact`, `/plan`, `/context`, `/model`, `/agent`, `/approve`, `/steer`…) and imports 14 plugin contracts. The web already reads `ComposerCommand` contributions for the same thing. | `apps/cli/src/repl-loop.ts:717-1056`, imports `:1-40`; `ComposerCommand` `packages/runtime-contracts/src/ui.ts:340-358` | each command's plugin, as a `ComposerCommand` (`run: Operation`) the REPL reads | L | yes: a plugin cannot add or replace a REPL slash command (only reach `/<table command>`) |
| C2 | `notre setup --web` serves `/api/setup/*` and reads ai-accounts' contracts: the setup app's server half sits in the CLI while its engine is plugin-manager's. | `apps/cli/src/commands/setup-web.ts:1-30` | plugin-manager (`cli/setup-web`, like `cli/setup-walk`) | M | partly |
| C3 | File-mention policy (binary extensions, 256 KiB inline, 20 MiB attach) is CLI-local while tools-core owns the web `file` `MentionSource`. | `apps/cli/src/mentions.ts:7-17` | tools-core | S | no (drift risk) |
| C4 | The turn driver (`chat`, `-p`, `headless`, `turn*.ts`) is a client of `threads`/`agent-loop`/`runs` operations. **Keep**: it is the CLI's command dispatch and rendering; the allowlisted formatters in `tooling/composition/allow.json` are already the plugins'. | `apps/cli/src/turn.ts`, `commands/{chat,headless}.ts` | — | — | no |

### TUI: `apps/tui/src`

| # | what | evidence | owner | cost | blocks |
| --- | --- | --- | --- | --- | --- |
| T1 | Six hand-written core screens belong to plugins; the seam (`notrecode.tui` + `./tui/<screen>`) exists and `core-screens.test.ts` already names each owner. | `apps/tui/src/app/screens/index.ts:47`; `apps/tui/test/core-screens.test.ts:13-23`: usage, health → observability; processes → processes; portals → portals; accounts → ai-accounts; elsewhere → runs | as listed | S each | yes: a plugin cannot replace `/usage` or `/health` |
| T2 | The slash table hard-codes plugin commands (`/goal`, `/inbox`, `/approve`, `/reject`, `/steer`, `/now`, `/model`, `/agent`) next to the shell's own. Same seam as C1. | `apps/tui/src/app/slash.ts:53-74` | as C1 | M (after C1's reader) | yes |
| T3 | Goal rules are restated in the TUI (`minEvidenceLength = 12` mirrors goals' `Statement`; pause/resume phases). | `apps/tui/src/app/goals.ts:4-23` | goals (export the rule from `@notrecode/goals/contracts`) | S | no (drift) |
| T4 | The `@` menu lists three hard-coded kinds; the web reads `MentionSource` contributions. | `apps/tui/src/app/mentions.ts:22-30` | the plugins that contribute `MentionSource` | M | yes |
| T5 | `model.ts` imports 9 plugin contracts (budgets, goals, inbox, reviews, mcp…) for its chips and dialogs. Follows T2/T4; same shape as web PP8(b). | `apps/tui/src/app/model.ts` imports | per plugin | L | partly |

### Web: `apps/web/src` (left after the first audit)

| # | what | evidence | owner |
| --- | --- | --- | --- |
| W1 | `core:webmcp` strip | `shell/regions.ts:83`, `shell/shell-view.ts:612` | webmcp |
| W2 | `core:review` card | `shell/thread/thread-regions.ts:79`, `thread-panel-part.ts:891` | reviews |
| W3 | `core:plan`, `core:context` | `thread-regions.ts:85,92`, `thread-panel-part.ts:825,841` | agent-loop |
| W4 | `core:live`, `core:reminders`, `core:queue` | `thread-regions.ts:94-96`, `thread-panel-part.ts:734-757` | processes+delegation, triggers, agent-loop |
| W5 | `core:meter` location half | `thread-regions.ts:97`, `thread-panel-part.ts:861` | workspace-jj |
| W6 | `syncDraftKind` | `shell/plugin-contributions.ts:32` | drafts |
| W7 | backup and health islands | `effect-ui/islands.ts:37-50` | R1's backup, observability |
| W8 | thread list, new-thread page, `thread` panel | PP8 | threads / `thread-ui` |

Each W row is the web audit's row 7, 18, 19, E2, 11, 12 and PP8; the files are `thread-panel-part.ts` and
`thread-regions.ts`, so they run as one batch after PP8(a), never in parallel with it.

## 2. Slices

Ranked by user value (what a person or plugin author can do afterwards), with disjoint file sets. Every slice: Phase 0
`jj git fetch` and rebase on `main@origin`; gates of `briefs/00-rules.md` rule 6; multi-file vitest on cachyos
(`remote-test.sh`).

**S1 — exposure entries to their owners (M1). L, staged.** (a) Move `toolsExposed` (+ `Exposure` Schema) from
`plugins/mcp/src/contracts.ts` to `packages/runtime-contracts/src/exposure.ts`; mcp re-imports it; update the 4 consumers
(`agent-loop/src/turn.ts`, `agent-toolkit/src/toolkit.ts`, `plugin-host/src/isolation/isolate-runner.ts`,
`apps/cli/src/exposed/manifest.ts`) and `tooling/plugin-contracts/generate.ts`. Fails first: a new
`packages/runtime/test/exposure-owner.test.ts` boots the default profile with `mcp` off and asserts `tools.exposed`
still lists `threads.list`. (b) Then per plugin group, one revision each: cut that group's rows from
`harness-exposures.ts` into the owner's `exposeTools(...)` in its `plugin.ts`, unchanged. Order: runs, threads, accounts
(ai-accounts), vcs/workspaces (workspace-jj), inbox, then the rest. Proof each step: `node --run regen -- --check`
(the CLI snapshot `builtin-operations.gen.ts` is byte-identical), `plugins/mcp/test/render.test.ts`,
`apps/cli/test/render-parity.test.ts`, `pnpm run audit` reports no unclassified op. Ends with `harness-exposures.ts`
deleted.

**S1 decision (`DECIDED`, lead, 2026-12-04).** The exposure contract (`toolsExposed`, `Exposure`) lives in
`packages/runtime-contracts/src/exposure.ts` (subpath `@notrecode/runtime-contracts/exposure`); every owner declares its own
entries next to its operations; the registry operation (`tools.exposed`) lives in a small core `exposure` plugin, not in
`mcp`, so switching MCP off keeps every other channel. A test fails when an operation marked exposed has no entry.

**S2 — TUI core screens to their plugins (T1). S each, mechanical.** Per screen: move
`apps/tui/src/app/screens/<x>.ts` → `plugins/<owner>/src/tui/<x>.ts` (import from `@notrecode/cli-plugin/tui`,
`export default`), add `./tui/<x>` to the owner's `exports` and a `notrecode.tui` row (screen, title, slash, module,
operations), drop it from `ScreenRegistry.core`, move its row from `coreScreens` to `pluginScreens` in
`apps/tui/test/core-screens.test.ts` (fails first while the file is still in core), repoint test imports, `node --run
regen` (`screens.gen.ts`). Order: usage + processes (no scene coupling), portals (its `when` reads `place`: keep it,
the contributed path ORs `availableOn`), accounts, elsewhere, health last (its scenes back `sandbox.test.ts` and
`ui-control-screen-act.test.ts` opens it by id: check `ScreenRegistry.of` loads a plugin screen before `tui.screen.act`).

**S3 — REPL and TUI read `ComposerCommand` (C1, T2). L.** Add a reader in `packages/cli-plugin` (`composerCommands`
from `ui.contributions`, `run: Operation` only, `{threadId}` substitution); the REPL's `slash` falls through to it before
`/<table command>`; the TUI's `slash.ts` appends them. Move `/handoff`, `/compact`, `/rewind`, `/fork`, `/inbox`,
`/usage` one per revision into their plugins as `ComposerCommand`s (the web gets them too). Shell-owned and kept:
`help`, `exit`, `quit`, `new`, `threads`, `switch`, `project`, `detach`, `status`, `model`, `agent`, `approve`,
`reject`, `steer`, `now`, `interrupt` (run control). Fails first: a fixture plugin's `ComposerCommand` runs from the
REPL test harness (`apps/cli/test/repl*.test.ts`) and from the TUI slash menu.

**S4 — backup out of the runtime (R1, W7 half). M.** New `plugins/backup` with `backup.ts`, `backup-archive*.ts`,
`backup-contracts.ts`, `backup-staged.ts`, `backup-plugin.ts` and the web island from `apps/web/src/web/views/islands/`;
the runtime keeps a `builtin({ id: 'backup', load: loadPlugin('@notrecode/backup') })` row. Pinned lists (rule 8):
`builtins.test.ts`, `runtime.test.ts`, `apps/cli/test/w1.test.ts`, `distribution.json`. Fails first: a
`tooling/composition` boundary row that forbids `packages/runtime/src/backup*.ts`.

**S5 — declared, not listed (R5, R6). S.** R6: an `ownerOnly: true` field on `defineOperation` (kernel `operation.ts`),
set on the three ops, `owner-token.ts` reads it; test: a fixture op marked `ownerOnly` is refused to a non-owner token.
R5: `notification-audience.ts` asks every op tagged `notificationAudience` (an exposure group) instead of the two ids;
test: a fixture roster plugin's audience resolves.

**S6 — doctor checks and toolchain to owners (R2, R3). M.** `toolchain*.ts` → `plugins/toolchain` contributing its
`health.list` check and `notre doctor` row; the accounts check → ai-accounts' contribution. Fails first: with ai-accounts
off, `notre doctor --json` has no `accounts` row (today: `skipped`).

**S7 — secrets catalog to secret-stores (R4). S.** Move `secrets-catalog.ts` and its `secrets-builtin.ts` load into
`plugins/secret-stores`; the account uses become an ai-accounts contribution.

**S8 — small drift fixes (C3, T3, M2). S.** Export `minEvidenceLength` and the phase rule from goals; export the mention
limits from tools-core; `mcp.surface.core` setting.

**S9 — web leftovers (W1–W6).** One batch after PP8(a), as the web audit's §0 "Next run".

## 3. Progress

Verified on `main@origin` `a10132a0`, 2026-12-07 (file:line or test named per row).

| slice | state |
| --- | --- |
| S1 exposure entries to owners | not started: `plugins/mcp/src/harness-exposures.ts` (2,364 lines); no `runtime-contracts/src/exposure.ts` |
| S2 usage → observability, processes → processes | landed (`5b554894`; `apps/tui/test/core-screens.test.ts`) |
| S2 portals → portals (manifest rows gain `needsThread`: the screen is offered only while a thread is open) | done in this run; `core-screens.test.ts` |
| S2 accounts → ai-accounts | done in this run; `core-screens.test.ts`, `plugins/ai-accounts/test/tui-account-quota-words.test.ts` |
| S2 elsewhere → runs (listed like every plugin screen: always on this installation, on a remote while `runs.elsewhere` is exposed) | done in this run; `apps/tui/test/screen-elsewhere.test.ts` |
| S2 health → observability (the scene picker loads the plugin screens a scene names; controller tests that need a drawn screen on the first answer use the core Plugins screen) | done in this run; `apps/tui/test/sandbox.test.ts`, `screen-overlay.test.ts`; S2 complete: only `index.ts`, `plugins.ts`, `spec.ts` stay in core |
| S3(a) reader `@notrecode/cli-plugin/composer-commands` (operation commands only); TUI lists contributed rows after screens, REPL falls through to them before table commands; `/compact` and the TUI's `/plan` alias now come from agent-loop's contribution (`force: true`) | done in this run; `apps/tui/test/slash-contributed.test.ts`, `apps/cli/test/repl-contributed.test.ts` |
| S3(b) `/fork` (threads), `/handoff` (handoff), `/rewind` (checkpoints), `/inbox` (inbox), `/usage` (usage) are their plugins' `ComposerCommand`s; the REPL keeps none of them. `ComposerCommand` gains `terminal` (the operation a terminal runs where `run` drives the page) and `opens` (the answer's thread a terminal moves to; unresolved is the typed `ComposerOpensMissing` with a hint); words after the name parse with the operation's `notre` grammar (`generatedArgv`, shared with the thin REPL; `exposedPlan.forOperation` covers operations a hand-written command serves); a run the answer names is followed. The TUI lists a screen or its own view of the same name first (`/handoff`, `/usage`, `/inbox`) | done in this run; `apps/cli/test/composer-commands-terminal.test.ts`, `repl-contributed.test.ts`, `threads-tree.test.ts`, `w1.test.ts`, `apps/tui/test/slash-contributed.test.ts`. ⚠ the web composer does not read `opens` yet (its `/fork` and `/handoff` open the operation's form) |
| S4 backup → `plugins/backup` (id `backup`; exports `.`, `./contracts`, `./ui/backup`) | done in this run: the plugin owns `backup.ts`, `backup-archive*.ts`, `backup-contracts.ts`, `backup-plugin.ts` and the Settings island as a `SettingsSection` (core `islands.ts` entry, `island-loaders.ts` row and `islandSections` row deleted); the runtime keeps the `builtin` row (`backup-builtin.ts` reads `RuntimeConfig`/`PluginControl` and hands `{ home, dataDir, sqlite, expose }`, so no plugin→runtime dependency and no cycle) and **one backup file, `backup-staged.ts`**: the boot swap must run before SQLite opens and on a build without the package, so it is composition, not the plugin's (the staging name both sides read is `@notrecode/runtime-contracts/backup`). `distribution.json` ships `@notrecode/backup`; the runtime backup tests and the two web island tests moved to `plugins/backup/test`; `plugins/backup/test/plugin.test.ts` proves the ops served with it on and the installation booting with it off; `apps/web/test/islands.system.test.ts` opens its section. Checks: regen, typecheck, ratchet, `lint:unused`, `lint:cycles`, boundary, bundle budgets, backup+runtime+CLI unit files on emi (15 files, 70 tests) |
| S5 R6 owner-only declared: `OperationDef.ownerOnly`, set on `approvals.getMode`, `approvals.setMode`, `profiles.create`, `secrets.reveal`; the transport refuses it to any credential but the owner's even where an exposure lists it (it was a list only a page-guard test read); `ownerOnlyOperations` deleted | done in this run; `packages/transport/test/owner-only.test.ts`, `packages/runtime/test/exposure-groups.test.ts` |
| S5 R5 audiences through a seam: `notifications.audience` (runtime's core plugin declares it and refuses what nobody decides); members and team each `around` it for their audiences (`whenLoaded`); `members.notificationAudience` and `team.notificationAudience` deleted | done in this run; `packages/runtime/test/notification-audience.test.ts` (a third roster plugin resolves; red on the old resolver) |
| S6 toolchain → `plugins/toolchain` (R3) | landed 2026-12-06 (`plugins/toolchain/src`) |
| S6b toolchain as its own built-in id and setting, separate from `doctor` (`DECIDED`, lead for the owner, 2026-12-06; plans/09) | not started: `packages/runtime/src/doctor-builtin.ts:33-48` still loads it |
| S6 accounts check | not started: `packages/runtime/src/doctor-plugin.ts:289` |
| S7 secrets catalog | not started, and M rather than S: `packages/runtime/src/secrets-catalog.ts:6-12` reads `RuntimeConfig`, `ConfigStore`, `LiveConfig`, `PluginControl` and `loadPluginEffect`, runtime services a plugin cannot import; it moves once those reads are operations (`config.*`, `plugins.list`) |
| S8 drift fixes | not started: `apps/tui/src/app/goals.ts:7`, `apps/cli/src/mentions.ts:7-17` |
| S9 web leftovers | not started: `apps/web/src/web/shell/thread/thread-regions.ts:95-123` `core:*` items |

Resume here: S7 (its runtime reads as operations first), then S6b/S6; S1(a) only on the lead's go (it holds other lines while its 187-file sweep lands). The TUI's own `/inbox` view and `/goal` stay TUI code until T5. S3(a) gives unify-duplicates D5 its reader.
