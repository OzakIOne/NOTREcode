# Composition from profiles: one plugin anatomy, thin apps

Status: working plan, written 2026-12-13 from the 2026-12-13 composition audit (a read-only pass over `main`: one
anatomy note and 28 findings files, kept outside the repository). Counts marked ✓ were re-checked on main (ls/grep/wc
only); the rest come from the audit and carry their file:line. Nothing in it was built or run. Status tags as in
[plans/README.md](../README.md); every §8 decision is `OPEN` until the owner answers, with the recommended pick named.

This plan absorbs three earlier ones (§10): the composition plan (distribution manifest, loader tables,
`dist/forge.json`, the libSQL pilot), the CLI core split (bootstrap and offline lists, profile plugin sources, packs
rejected) and the package half of [repo-layout](repo-layout.md) (`docklayout` → `plugins/`, builtin entries into their
plugins). Their bodies are in the version control log (`jj file show -r 5b3f4da4 plans/work/composition.md`,
the same for the CLI core split file); their open items are rows here.

## Progress

| Wave | What | Status |
| --- | --- | --- |
| 0 | Guards (G1–G14), loader seams, service tags and exposure SDK out of the runtime and mcp | `OPEN`, not started |
| 1 | The runtime gives every plugin entry back (`src/builtin.ts` per plugin) | `OPEN`, not started |
| 2 | Raw HTML/JS UI → Effect UI islands; no docklayout dependency; web test kit adoption | `OPEN`, not started |
| 3 | Web leaf moves into their plugins | `OPEN`, not started |
| 4 | The thread panel and the chat stack | `OPEN`, not started |
| 5 | TUI and CLI features to their plugins | `OPEN`, not started |
| 6 | The profile drives every surface; exposure audiences per operation | `OPEN`, not started |

Resume here (2026-12-13): plan versioned; wave 0 has not started. Next: the owner's answers to §8, then wave 0A (lead
scripts S1–S4 in a quiet window, the `docklayout` move of §10.3 right after S3) and the 0B chunks in parallel. Update
this table when a wave lands.


## 1. Diagnosis

The kernel/contribution model is sound and three pieces are already right: `plugin-host` (names no plugin),
`notrecode.cli`/`notrecode.tui` manifest rows, and `ui.contributions` → `PluginUi.syncContributions`. What is wrong is
**where composition happens**: it is compiled into `packages/runtime` and `apps/*` as lists of every plugin.

| Symptom | Count | Worst examples |
| --- | --- | --- |
| Runtime depends on plugins | ✓123 `@notrecode/*` deps, 113 of them plugins | `packages/runtime/package.json:24-146` |
| Plugin entries written in the runtime | ✓54 `packages/runtime/src/*-builtin(s).ts` (~3 075 lines) + 11 inline entries in `builtins.ts:527-932` + 13 in `packages/capability-builtins` + a 3rd copy in `packages/sdk/src/local.ts:24-107` | `agent-browser-builtin.ts` (all `browser.*` exposures), `activity-builtin.ts` (an `activity.scan` impl), `chat-bridge-builtin.ts` (Discord adapter) |
| Plugins owning their entry | ✓28 of 128 have `src/builtin.ts` | workstream, tailscale, comments, evals, disk |
| Ways to register a plugin | 7 (wrappers, gen `/builtin`, host-appended, capability-builtins, sdk local, hosted extras, plugin-host) | the audit's runtime findings, summary 2 |
| Static plugin tables in apps | ✓144 island rows `apps/web/src/web/plugin-islands.gen.ts`, ✓60 `apps/tui/src/app/screens.gen.ts`, CLI `contract-loaders/contributed-*.gen.ts` | all scanned from `plugins/*`, not from a profile |
| App deps on plugins | ✓apps/web 100, cli 66, tui 67 `@notrecode/*` deps; ≈64 web / 14 cli / 7 tui `src` files value-import a plugin | `views/discover-panel.ts`, `views/picker-component.ts`, `cli/src/repl-loop.ts` |
| Plugin features living in shells | web ≈17.8 k lines outside `views/` (thread panel 7 517), plugin-manager ≈7.2 k, config Settings ≈4.5 k, agent-loop ≈3 k, drafts 1.2 k; TUI 9 features in `model/update/commands`; CLI REPL/chat/headless/TUI/replay | `apps/web/src/web/shell/thread/*`, `ui-control/commands.ts:46-216` (133 rows), `replay/page.ts`, `apps/cli/src/commands/replay.ts`, `apps/tui/src/app/update.ts` (2 174) |
| Central hand lists of other plugins' ops | ✓`packages/runtime/src/exposure.ts` 1 136 lines (~728 op ids); ✓`plugins/mcp/src/harness-exposures.ts` 2 588 lines (CLI/render of ~50 plugins) | golden rule 16 |
| mcp is a fake plugin | 124 `plugins/*/src` imports of `@notrecode/mcp/contracts` for `exposeTools` | disabling mcp kills the generated CLI and the palette catalog |
| Raw HTML/JS UI | ✓19 files, 7 290 lines in 10 places | `packages/runtime/ui/secrets.js` 1 384, `plugins/fleet/ui/fleet-panel.js` 954, `server-clients/ui/clients-*.js` 1 367, `presence/ui/watching.js` 785, `compositions/ui/operations.*` 1 083, `agent-mail`, `task-collab`, `agent-loop/ui/*.js`, `artifacts/ui/render-card.js`, `portals/ui/portals-status.js` |
| Plugins depending on docklayout | ✓12 `plugins/*/package.json` | root cause: generic `serveUiFolder` lives in `packages/docklayout/src/serve-ui.ts` |
| UI source kinds | 5 + a core-island registry (`Builtin` dead, `Module`, `Island`, `Island.path`, `Frame`) | `runtime-contracts/src/ui.ts:153-176`, `apps/web/src/web/effect-ui/islands.ts` |
| Boot order = list order | ~40 ordering comments | `packages/runtime/src/builtins.ts:589-931` (breaks architecture rule 3) |
| Evidence outside plugins | most `features.json` point at `apps/*/artifacts`, `apps/*/test` | ≈60+60+60 web system tests test one plugin each |
| Comment garbage | `apps/web/src/bundle-size.ts` ✓1 014 lines, ~872 comment | `// Raised … on …` changelog |
| Research weight | `docs/research/` 171 entries, 60 MB (51 MB artifacts) | council PNG folders |
| Browser test cost | 357 `apps/web/test/*.system.test.ts`; ≈230 full dev-server boots removable | `dev-session.ts` 36–62 s cold boot each |

Root causes (fix these, the rest follows): (1) the runtime service tags (`RuntimeConfig`, `Secrets`, `PluginControl`,
`ConfigStore`, `LiveConfig`, `WebAppMount`, `TrustStore`, `FederationMount`) live in `packages/runtime`, so a plugin's
`./builtin` cannot reach them (`builtin-kit.ts:4-6`); (2) the exposure SDK lives in a plugin (mcp); (3) UI-folder
serving and the `ui.*` contribution base live in a plugin (docklayout); (4) surface tables are generated from the
monorepo, not from the resolved profile; (5) shells have no seam for several contribution kinds (boot routes, snapshot
lists, TUI slots/cards, CLI status sections, approval previews), so features were hard-wired instead.

## 2. Target architecture

### 2.1 One plugin anatomy (workstream shape; the audit's anatomy note §1)

```
plugins/<id>/  package.json (exports + notrecode manifest) · README.md · features.json · ui/scenes.ts · artifacts/ · test/
  src/builtin.ts    data: id, description, enabledByDefault, config Schema, requires, load() => import('./plugin.ts')
  src/plugin.ts     one definePlugin; everything is a contribution (impl, exposeTools, contributeUi, migrations, mounts)
  src/contracts.ts  Schemas + operation contracts (exposure audience declared per operation)
  src/ui-metadata.ts UiContribution rows; src/ui/*.ts Effect UI islands; src/tui/*.ts screens; src/cli/* only if exceptional
```

Manifest (`package.json#notrecode`, Schema in `packages/runtime/src/manifest.ts:197-262`) gains: `entries.builtin`,
`requires.plugins` (moved from code), `notifications`, `serves` (long-lived ops for `notre serve`), `mounts` (HTTP
prefix → module), `ui.root`, `cliGroups`/`cliGuide`, `web.lazyDeps`, `web.lends`, `extends` (documented extension
subpaths). Privileges (approval issuer, arranger) are **granted by the profile**, never self-declared.

### 2.2 Profile-driven dynamic loading

1. An app parses argv/URL, picks a profile (distribution default ⊕ installation ⊕ user ⊕ project overlay,
   `UserProfiles.overlay`), and asks the runtime for the **plugin index** of that profile.
2. The index resolves each enabled id through sources: distribution packages → `plugins.lock.json`/marketplace
   installs → `.notrecode/plugins` → project dirs (`packages/runtime/src/profiles.ts:112-135`, already exists for
   third-party). Each row: `{ id, package, manifest, entryPath, configJsonSchema, operationIds, surfaces }`.
3. **Boot cache/snapshot.** `<home>/cache/plugin-index.<profileHash>.json`, keyed by a stat signature of
   `config.json`, `plugins.lock.json`, the profile files and the build id (pattern: `apps/cli/src/exposed/manifest-file.ts:56-113`).
   A hit = one JSON parse + one lazy `import()` per enabled entry. A release build embeds the same index for the default
   profile plus a `{ spec → chunk }` import map owned by `apps/cli/build.ts` (bundlers cannot follow `import(var)`); a
   marketplace install invalidates it. The CLI's command snapshot (`command-boot.ts`), the TUI screen table and the web
   island map are **derived from the index**, not from `plugins/*`.
4. Web: the server sends the active `UiContribution` rows; one resolver imports islands by specifier (bundled chunk map
   for shipped packages, served `ui.module` URL for installed ones, cached by content hash in the service worker).
5. Hot reload: built-ins load from manifest paths, so `--hot` becomes plugin-host's closure loader; delete
   `packages/runtime/src/hot-plugins.ts` maps (R30).
6. Order comes only from `requires`/`after`; per-surface sets (`cli`, `web`, `server`, `sdk`, `tui`) are profile
   documents in `distribution.json`, which deletes `packages/capability-builtins` and `sdk/src/local.ts`'s registry.

### 2.3 Dependency rules (enforced in §3)

1. `apps/*` → `packages/*` only (type-only imports of plugin `contracts` allowed until wave 6, then none).
2. `packages/*` → `packages/*` only. Runtime keeps: kernel, storage, transport, host, plugin-host, runtime-contracts.
3. `plugins/A` → `packages/*`; → `plugins/B` only via B's `contracts|settings|config|schemas` or a subpath B lists in
   `notrecode.extends`, and B ∈ A's `requires.plugins`. Prefer `Kernel.invoke` over importing B.
4. `src/ui/*` → `@effect/ui*`, `@notrecode/web-plugin/*`, `@notrecode/design/css`, own contracts. No `apps/**`.
5. `src/builtin.ts` → own contracts only; `plugin.ts` via dynamic import.
6. No relative import across roots (`../../../tooling/...`, `../../../apps/web/test/...`).

### 2.4 What stays outside `plugins/`

`apps/web`: entry, page-route resolver, layout host, slot/panel/palette/settings renderers, generic `ui-control`,
service worker. `apps/cli`: argv, help tiers, generic contributed-command loader, `ops`, `serve`, `server`, `plugins`,
`trust`, `lkg`, `upgrade`, `status` (core block). `apps/tui`: render engine, input, screen host, palette, generic
cards/slots. `packages/*`: kernel, runtime (config store, kernel assembly, profile + index resolution, generic
exposure), runtime-contracts (+ `services`, `exposure`, `ui-host`), plugin-host, web-plugin/cli-plugin SDKs (stripped
of feature code), design, storage (absorbs storage-sqlite), transport, host, sync, task-graph, replay (library),
ui-control, conformance, new `events-bus`, `web-testing`, `cli-testing`, `ui-scenes`.

## 3. Guards (land in wave 0; each freezes today's offenders in a JSON list that may only shrink)

All guard tests read the tree, so each is listed in `plugins/project-checks/src/tree-guards.ts` and runs in the land
gate. Allow files sit next to the test; a test also fails when an allow entry no longer offends (forces the shrink).

| # | Guard (test file) | Rule | Frozen today |
| --- | --- | --- | --- |
| G1 | `tooling/composition/test/apps-no-plugin.test.ts` | `apps/*/src/**` (not `*.gen.ts`) has no value import of a package under `plugins/` | ≈85 files (64 web, 14 cli, 7 tui) |
| G2 | same file, `literals` | no plugin package specifier or plugin op id string (`invokeById('starters.list')`, `'agent-loop.modelRoute'`) in `apps/*/src` | per-file counts, generated by the test's `--write` |
| G3 | `tooling/composition/test/packages-no-plugin.test.ts` | `packages/*/package.json` deps ∩ plugin packages = ∅ | runtime 113, capability-builtins 16, sdk 10, conformance 3, fanout 2, docklayout 1, language-host 1 |
| G4 | extend `tooling/plugin-boundaries/imports.ts` | cross-plugin imports only via contract subpaths or declared `extends`, and the target ∈ `requires.plugins` | from findings: ≈60 edges (runs root ×8, models root ×5, agent-loop root ×4, federation root ×5…) |
| G5 | `tooling/composition/test/no-raw-ui.test.ts` | no `*.html`/`*.js` under `plugins/*/ui`, `packages/*/ui`; no `Frame` source in first-party `ui-metadata` | 19 files |
| G6 | `packages-no-plugin` + knip | no plugin `package.json` dep on `@notrecode/docklayout` or any shell package; test-only deps in `devDependencies` | 12 docklayout dependents |
| G7 | `tooling/composition/test/builtin-home.test.ts` | no `packages/runtime/src/*-builtin(s).ts`; every plugin has `src/builtin.ts` exported `./builtin` | 54 files; 100 plugins without builtin |
| G8 | `exposure-ids.test.ts` | count of plugin op-id literals in `packages/runtime/src/exposure.ts` + `plugins/mcp/src/harness-exposures.ts` | ~728 + 366 rows |
| G9 | `apps-deps.test.ts` | `@notrecode/*` dep count per `apps/*/package.json` ≤ frozen | web 100, cli 66, tui 67 |
| G10 | `comment-blocks.test.ts` | no contiguous comment block > 40 lines in `src/**` | `bundle-size.ts`, `builtins.ts`, … (`--write`) |
| G11 | `evidence-home.test.ts` | `features.json` proof paths resolve inside the plugin, or in `apps/*/test` only for rows tagged `shell` | per-plugin counts |
| G12 | `no-cross-root.test.ts` | no `../../../{tooling,apps,packages,plugins}` imports | every `ui/scenes.ts` + ≈20 tests |
| G13 | widen `tooling/plugin-boundaries/cli-commands.ts` | scan all `apps/cli/src/**`, any plugin subpath (today only `commands/*.ts` + `/contracts`, evaded per `repl-loop.ts:252-256`) | 7 rows → ≈35 |
| G14 | `system-boots.test.ts` | count of `openSession`/`startServe`/`chromium.launch` calls in `apps/web/test` ≤ frozen | ≈360 |

## 4. Migration in waves

Sizes: S < ½ day, M 1–3 days, L > 3 days of executor work. Every wave lands as **one stacked line through one
gate**. Shared registry files are **integrator-owned**: executors never edit `packages/runtime/src/builtins.ts`
lists, `packages/runtime/package.json`, `distribution.json`, any `*.gen.ts`, `exposure.ts`, lockfile; they leave a
`INTEGRATOR.md` note per chunk, and the integrator applies them once and runs `node --run regen` on the stacked line.
Codemods touching > 50 files are **lead scripts in a quiet window** ([repo-layout §7](repo-layout.md#7-execution-method-one-script-one-quiet-window-pushed-by-the-lead) method), never executor chunks.

### Wave 0 — guards and loader seams (makes moving possible)

0A, lead scripts, sequential, quiet window (each one revision, verified with `test:remote -- typecheck`):
1. S1 service tags → `packages/runtime-contracts/src/services.ts` (8 tags, R4); rewrite importers. M.
2. S2 exposure SDK (`Exposure`, `exposeTools`, `toolsList`, `ToolDescriptor`) `plugins/mcp/src/contracts.ts` →
   `packages/runtime-contracts/src/exposure.ts`; codemod the 124 importers; drop mcp from ≈80 manifests. M.
3. S3 `packages/docklayout/src/{serve-ui,embedded-ui}.ts` + `ui.contributions/statusItems/contextCards/module` base →
   `packages/runtime-contracts/src/ui-host.ts` with manifest `ui.root`; then the `docklayout` →
   `plugins/docklayout` move (§10.3). L.
4. S4 `tooling/ui-scenes` → `packages/ui-scenes`; `apps/web/test/{dev-session,paired-page,served-app,scene-captures}.ts`
   + `fixtures/{appeared,plugin-slots,shell-root}.ts` → `packages/web-testing`; `apps/cli/test/harness.ts` →
   `packages/cli-testing`; rewrite relative imports. M.

0B, executor chunks in parallel (disjoint files):

| Chunk | Files | Output | Tests | Size |
| --- | --- | --- | --- | --- |
| 0.G guards | `tooling/composition/test/*` (new), `tooling/plugin-boundaries/{imports,cli-commands}.ts`, allow JSONs, `plugins/project-checks/src/tree-guards.ts` | G1–G14 with frozen lists | the guards themselves (fail-first: add a fixture offender) | M |
| 0.M manifest + index | `packages/runtime/src/manifest.ts`, new `plugin-index.ts`, `plugin-index-cache.ts`, `profiles.ts:112-135` | §2.1 fields, index + stat-signature cache, read alongside the gen tables (fallback kept one wave) | `packages/runtime/test/plugin-index.test.ts` (hit/miss/invalidate, profile overlay, missing source → hint) | L |
| 0.W web seams | `apps/web/src/web/shell-actions.ts` (`action()` gains `affects/keys/when/paletteless`), `ui-control/commands.ts` (delete `specs`), `ui-control/snapshot.ts` (list-provider contribution), `runtime-contracts/src/ui.ts` (`PageRoute`, `ToolView.approval`, `ListProvider`, delete `Builtin`) | one command shape, page-route and snapshot seams | `apps/web/test/{shell-actions,ui-control-*}.test.ts` | L |
| 0.T TUI seams | `apps/tui/src/app/{regions,layout,view}.ts`, `packages/cli-plugin/src/tui.ts` | TUI contribution source: `tui.status.items`, `tui.thread.card`, `tui.composer.above`, keys, from `ui.contributions` | `apps/tui/test/contributions.test.ts` | M |
| 0.C CLI seams | `apps/cli/src/commands/status.ts` (generic `StatusItem.section`), `command-table.ts` reads `cliGroups`, `guide.ts` reads `cliGuide`, `exposed/manifest.ts` reads runtime `exposure.list` not mcp | data paths only, rows still hard-coded | `apps/cli/test/{status,guide,command-table}.test.ts` | M |
| 0.X cleanup | `apps/web/src/bundle-size.ts` (keep 2-line rule + numbers), delete `web/instant/file-system.ts`, shims `web/design/*.ts`, `web/ui/button-classes.ts`, `effect-ui/plugin-module.ts`, `shell/lend-modules.ts`, Foldkit comments | — | `apps/web/test/bundle-budget.test.ts` unchanged | S |

### Wave 1 — runtime gives entries back (mechanical, after S1)

| Chunk | Plugins (wrapper → `plugins/<id>/src/builtin.ts` + `./builtin` export + manifest + `requires`) | Size |
| --- | --- | --- |
| 1a | activity, advisor, agent-browser (+ exposures into `plugin.ts`), agent-mail/thread-notify/task-collab (`collab-builtin.ts`), agent-plan/policies/references/project-checks (`dsh-ports-builtins.ts`), agent-presets, backup | M |
| 1b | best-of, carrier-iroh, carrier-lan, compositions (+ drop eager `external-hooks/block`), decide, delegation (from `triggers-builtin.ts`), goals, handoff, integration-queue, invites | M |
| 1c | keep-awake, leftovers (config Schemas from wrappers), launcher/prompt-stash/skills/ui-kit/whiteboard (`content-builtins.ts`), members, notification-os, observability, portals, pools, pr-steward | M |
| 1d | secret-stores (+ runtime `secrets-catalog.ts`, `secret-activity.ts`, `ui/secrets.js` → `plugins/secret-stores`), secret-vaults, self-improve, share-links, side-chat, spaces, starters, team, tui-mcp, web-auth, web-tools, web-app, workflows, toolchain (+ `doctor-plugin.ts` → new `plugins/doctor`) | L |
| 1e | capability-builtins dissolve: agent-loop, agent-runtimes, ai-accounts, checkpoints, code-intel, codemode, instructions, memory, models, processes, terminal, sessions, tools-core, watchtower, workspace-jj (id `workspace` → `workspace-jj`); chat-discord profile | L |
| 1f | `builtins.ts` inline: threads, runs (+ `elsewhere-server.ts`), inbox (+ web-push sibling), notification-routing, mcp (+ `mcp-endpoint.ts`), budgets, presence, participants, server-clients; notification kinds → manifest (R6–R8) | L |
| 1g | `profiles.ts` + `compute-hosted.ts` + `config.ts`: fleet, federation, compute + 5 adapters as profile plugins with `requires` (R10); `serves` (R9); relay wiring (R15–R16); integration-queue swap (R17) | L |
| 1h | `server.ts` mounts → `mounts` manifest: artifacts, share-links, cache (+ `cache-tokens.ts`), triggers webhook, mcp path (R11, R19) | M |

Integrator: delete `packages/capability-builtins`, `sdk/src/local.ts` registry (boot an `sdk` profile), gen tables
from runtime (`builtin-entries.gen.ts`, `plugin-loaders.gen.ts` → CLI build map), runtime deps → 6. Tests: each
chunk moves the wrapper's test (`packages/runtime/test/<id>-builtin.test.ts`) into the plugin; integrator runs
`packages/runtime/test/{builtins,profiles,boot}*.test.ts` + `tooling/composition/test/*` remotely, plus the CLI start
bench (`node --run test:remote -- unit apps/cli/test/start-budget*`).

### Wave 2 — raw UI → Effect UI islands, drop docklayout deps, test kit adoption

One chunk per plugin folder (disjoint): 2a agent-mail, 2b task-collab, 2c compositions (Operations browser as island,
optionally own plugin), 2d fleet (panel + chip, `ui-metadata.ts`), 2e presence (watching chip), 2f server-clients,
2g portals chip (reuse `src/ui/portals.ts`), 2h artifacts `render-card` (no jsDelivr), 2i agent-loop `question-card`,
`tool-meta`, `turn-footer` (one question card replaces 3 copies; delete `src/web-views.ts`), 2j secrets UI in
secret-stores. Each: `src/ui/<view>.ts`, `ui-metadata.ts`, `ui/scenes.ts`, `test/<view>.effect.test.ts` (2 instances),
desktop+phone screenshots in `artifacts/`. Sizes M except 2d, 2f, 2j L. Integrator: delete `Frame`/`Module` kinds and
`apps/web/src/web/effect-ui/islands.ts` once G5 list is empty. 2k (test track): the 40 MERGE/DELETE web system tests
and adoption of `web-testing` helpers (viewports, `runPageCommand`, `servedSession`, `sandboxSession`) — `apps/web/test`
only, chunked by filename a–f / g–p / q–z. M each.

### Wave 3 — web leaf moves (one plugin per chunk; mount-line removals in shared shell files are integrator-owned)

| Chunk | Moves | Target |
| --- | --- | --- |
| 3a | `views/islands/health-component.ts` | `plugins/observability/src/ui/health.ts` (`SettingsSection`) |
| 3b | `views/discover-{component,panel,render}.ts` + `packages/discover-ui` + `url-state.ts` discover fields | `plugins/plugin-manager/src/ui/discover/` (`PanelKind discover`) |
| 3c | `views/plugin-manager-component.ts`, delete `plugins-component.ts` + packs duplicate, `plugin-groups.ts`, setup/onboarding sections | `plugins/plugin-manager/src/ui/manager.ts` |
| 3d | `views/starter-tasks.ts`, `starters-mount.ts` | `plugins/starters/src/ui/starters.ts` slot |
| 3e | `views/thread-holds-*.ts`, `shell/thread/holds-part.ts` | `plugins/threads/src/ui/holds.ts` |
| 3f | `views/reminders-component.ts` | `plugins/triggers/src/ui/thread-reminders.ts` dock slot |
| 3g | `views/review-card-*.ts`, `shell/thread/review-card-part.ts`, `review.*` commands | `plugins/reviews/src/ui/review-card.ts` + `PageCommand`s |
| 3h | `views/add-machine-dialog.ts`, `add-flow-drafts.ts`, `shell/thread/fleet-link.ts` | `plugins/web-app/src/ui/` (or the servers split, §8 D9) |
| 3i | `views/{draft-sync,composer-cursors,composer-presence,cursor-overlay,perfect-cursor}.ts` | `plugins/drafts/src/ui/` behind a composer-binder slot |
| 3j | `views/config-component.ts`, `setting-*.ts`, `settings-sections-*`, `save-target.ts`, theme picker | config → `plugins/config/src/ui/`; generic setting controls → `packages/web-plugin/settings-form`; picker → themes |

Each chunk carries its own CONVERT-TO-SCENE tests from the test triage (the plugin's rows in the audit's web test triage)
into `plugins/<id>/test/`. Sizes: 3a S, 3d S, 3e S, 3f M, 3g L, 3b L, 3c L, 3h M, 3i M, 3j L.

### Wave 4 — the thread panel and the chat stack (L; sub-waves keep one executor per shared file)

1. 4a agent-loop dock: `views/queue-component.ts`, `queue-change.ts`, `thread-context-component.ts`,
   `running-tool-component.ts`, `live-work-component.ts` → `plugins/agent-loop/src/ui/*` slot items; approval
   commands as `PageCommand`s; palette Approve/Reject/Interrupt tags deleted; palette catalog from `ops.list`.
2. 4b `approval-preview.ts` per-tool switch → `ToolView.approval` data in tools-core, processes, web-tools.
3. 4c models picker (`views/picker*.ts`, `shell-model.ts` picker state) → `plugins/models/src/ui/picker.ts` with
   `models.route.set`/`models.fallbacks.set` ops.
4. 4d webmcp page half (`web/page-agent.ts`, `shell/webmcp-strip.ts`, model fields) → `plugins/webmcp/src/web/`;
   presence follow mode → `plugins/presence`.
5. 4e **new `plugins/replay`**: `apps/web/src/web/replay/{page,replay-page,player,transport,scene}.ts`,
   `apps/tui/src/replay/*` (≈1 000 lines), `apps/cli/src/commands/replay.ts`, cli rows `replay*`; `PageRoute
   {param:'replay'}`; Replay *mode* (`thread-replay`, `scrub*`, `presenter`) goes with 4f.
6. 4f threads takes its panel: `shell/thread/*` (7 517), `timeline.ts`, `find-in-thread.ts`, thread list state, default
   layout as profile data, lent modules via `web.lends`; split by region (header, timeline, composer, run-control).
7. 4g boot routes as `PageRoute`: login (web-auth), `#pair` (relay), `?setup` (plugin-manager), `?gallery` (design).

### Wave 5 — TUI and CLI features to their plugins

TUI (one chunk per plugin, each deletes its `Feature` literal, model fields and cases): budgets chip (S), ctx chip →
agent-loop (S), slash aliases → owners (S), plugins screen → plugin-manager (S), goals (M), reviews card (M), question
card (M), starters `composer.above` (M), inbox as screen + web-auth row renderer (L), tui-mcp pairing (M).
CLI: 5a new `plugins/chat-cli` (or agent-loop, §8 D3) takes `repl-loop.ts`, `turn*.ts`, `thread-picker.ts`,
`mentions.ts`, `commands/{chat,headless,repl}.ts`, `replCommands`; delegation wait loop (`turn.ts:612-684`) →
delegation op (L). 5b `commands/tui.ts`, `shared-server/thin-tui.ts` → apps/tui manifest `cli` rows (M). 5c status
sections → inbox, models, runs, processes, keep-awake, leftovers, fleet (M). 5d `setup` → plugin-manager, `logs`
named-process → processes, `redactText` → `runtime-contracts/text`, `scripted.ts` → models, web stitches
(`login-link.ts`, `hot-web.ts`, `servers-config.ts`) → web-auth/web-app (M). 5e groups/aliases/guide chapters →
manifests; codemode ops renamed `codemode.run/api` (S).

### Wave 6 — profile drives every surface; security metadata

1. 6a islands/screens/CLI tables generated from the plugin index (fix `tooling/plugin-islands`,
   `tooling/plugin-surfaces`); server sends active contributions; apps deps → web ≈5, cli ≈6, tui < 10 (G9 → floor).
2. 6b exposure audiences on `defineOperation` (`exposure: ['default'|'ui'|'admin'|'guest']`), one chunk per plugin
   group, **with a set-equality snapshot test** of today's four lists taken first; privileges → profile (R20).
3. 6c dissolve `harness-exposures.ts` into each owner's `exposures.ts` (one chunk per prefix: runs, threads, accounts,
   vcs, config, workspaces, backlog, inbox, sessions, memory, models, observability).
4. 6d remaining test relocation + evidence moves per plugin (G11 → 0); fold research notes per plugin (§6).

Rough total: ≈95 chunks, ≈45 executor-weeks; waves 0–1 are the critical path (≈2 weeks with 6 executors).

## 5. Per-plugin verdicts (all 128)

| Verdict · top issue | Plugins |
| --- | --- |
| **self-contained** (model shape; gaps: evidence in `apps/*`, scenes import `tooling` relatively, ops in `exposure.ts`) — 24 | workstream, workstream-github, timestamps, themes, thread-titles, tailscale, swarm, tunnel, tweet-context, vision, evals, disk, diagrams, catch-up, comments, fork-sync, host-monitor, host-open, inspect, project-scripts, secret-sharing, agents (AgentTones leak), agent-toolkit (builtin not data-only), annotations |
| **self-contained**, only the entry lives in the runtime — 10 | carrier-iroh, carrier-lan, policies, pools, pr-steward, prompt-stash, references, secret-vaults, side-chat, acp (no manifest/`requires`; CLI-only) |
| **needs-rewrite** (raw HTML/JS UI, docklayout dep) — 9 | agent-mail (Frame), task-collab (Frame), compositions (Operations browser 1 083 l), fleet (954+85 l JS, hosted extra), presence (785 l JS + follow mode in shell), server-clients (1 367 l JS), portals (status chip JS dup), artifacts (`render-card.js`, CDN Mermaid), observability (4 plugins in 1 package + runtime stores) |
| **needs-split XL** (feature lives in the shells) — 9 | threads (7.5 k-line panel, Replay mode), agent-loop (3 raw JS, queue/context/run-control/picker/REPL, 4 answer UIs), plugin-manager (≈7.2 k web UI, TUI plugins screen, setup), config (≈4.5 k Settings UI; depends on runtime), runs (1.6 k run-control, inline entry; core? §8 D1), mcp (exposure SDK + 2 588-line foreign renders), webmcp (page half in shell), web-app (two jobs; fleet UI in shell), tools-core (approval preview switch; `approvals` sub-plugin) |
| **needs-split HIGH** (runtime glue or shell feature) — 21 | inbox (inline 250 l, 13-producer list, TUI overlay), notification-routing (runtime glue), triggers (serve, webhook, dock), relay (`profiles.ts`, pair page), chat-bridge (adapter in runtime), cache (HTTP mount), share-links (mount), external-hooks (always loaded via compositions), secret-stores (absorb runtime `secrets` + 1 384 l JS), reviews (card in web+TUI), models (picker; no manifest), ai-accounts (capability entry; onboarding literals), workspace-jj (wrong id; clone dialog in shell; oversized), web-auth (login page, `session.ts` import), drafts (1.2 k composer collab in shell), starters (both shells), processes (capability entry; approval preview; `logs`), budgets (TUI chip), goals (TUI chip/slash dup), federation (hosted extra; top-level config), delegation (CLI wait loop) |
| **needs-split M/S** (entry in runtime/capability-builtins + small leaks) — 52 | activity (impl in runtime; 2 CLI renderings), advisor (models root), agent-browser (exposures in runtime), agent-plan (test-only deps), agent-presets (`widened.ts`), agent-runtimes (5 definePlugins, capability entry), assist (CLI-only, depends on runtime), backlog (dead docklayout row), backup (staged restore in runtime), best-of (runs root), chat-discord (composed in runtime), checkpoints, code-intel, codemode (`code.*` clash), compute (adapter switchboard), compute-hetzner, compute-local (test adapter in product), compute-microvm (dangling `relay-main.ts`), compute-ssh, decide (models root), discovery (name clash with Discover), drop (`seal.ts` crypto dup of relay), dsh-compat (owner path hard-coded), handoff, instructions (wrapped twice), integration-queue (1 832-line plugin.ts), invites, keep-awake (config in wrapper), launcher (features.json owned by shell), leftovers (ledger dup in CLI daemon), members, memory (owns generic `redaction`), notification-os, pairing (loads inside relay), participants, plans (runs root), project-checks (repo policy in plugin), self-improve, sessions (3 plugins, 1 row), skills (double wrap), spaces, storage-libsql (no manifest), team (federation root), terminal, thread-notify, toolchain (inline in doctor), tui-mcp (id `tui`), ui-kit, watchtower (1 750-line TS catalog), web-tools, whiteboard (dup config Schema), workflows (Schema only in runtime) |
| **delete / relocate** — 3 | storage-sqlite (merge into `packages/storage`), events-bus (→ `packages/events-bus`, a library), compute-docker (⚠ overlaps compute-microvm `docker` engine; §8 D8) |

Totals: 34 self-contained · 9 needs-rewrite · 82 needs-split · 3 delete/relocate.

## 6. docs/research triage

171 entries, 60 MB. Outcome (the audit read entries 1–86 and 87–171 in two passes):

1. **KEEP → root `research/`: 21 notes + the generated index** (8 + 13: e.g. `cli-core-split-2026-12-06.md`,
   `agents-as-players`, `memory-review`, `multiplayer`, `model-picker`, `workstream-backends`, `work-hierarchy`,
   `ux-patterns` source, `synthesis`). The move is one scripted revision: `tooling/regen/research-index.ts:10`,
   `tooling/regen/generated.ts:133`, `tooling/land-line/classify.sh:16`, `tooling/land-shard`,
   `tooling/agents-md/{agents-md.ts:645,baseline.json}` and their tests, and `../../` → `../` in 55 files.
2. **FOLD then delete: ≈77 notes** into the owner README "Design" section (one revision per plugin, comments in
   code repointed to the README anchor). Notes whose code still sits in a shell (replay, Settings, setup, Health,
   carets, Discover) fold **in the revision that moves the code** (waves 3–5), never into `apps/web/README.md`. Two
   become package docs: `sync-engine-2026-12-07.md` §9.9 → new `packages/sync/README.md`; `thread-questions` → the
   questions owner's README. `composition-audit-2.md` → `tooling/composition/README.md` (a test reads it by path).
3. **DELETE: ≈67 notes + all council/artifact folders** (≈55 MB, ≈190 files; every decision is already a `plans/` row).
4. Order: deletes first (S), folds per plugin with its wave, the `research/` move last.

## 7. Browser-test triage (357 `apps/web/test/*.system.test.ts` + 21 in plugins/packages)

| Verdict | a–f | g–p | q–z | plugins/pkgs | Total |
| --- | --- | --- | --- | --- | --- |
| KEEP-E2E (real network, SW, HMR, identity, layout/pointer) | 30 | 18 (+17 retarget to scene viewer, no dev process) | 79 | 12 | 156 |
| SPLIT (keep layout part) | 9 | — | — | — | 9 |
| CONVERT-TO-SCENE (plugin `ui.effect` scene, `bootShell` shell scene, or op test) | 35 | 59 | 70 | 4 | 168 |
| MERGE/DELETE | 11 | 15 | 14 | 2 | 42 |

Shared helpers (wave 0 S4 + wave 2k; one each): `packages/web-testing` (dev-session, paired-page, served-app,
`SessionLayer` one session per file, `launchBrowser` honouring `NOTRECODE_BROWSER`, `sandboxSession`,
`sceneViewerPage`, `runPageCommand` replacing ≈30 palette-typing helpers, `viewports` replacing ≈255 literals,
`waitConnected`, `openThread`, `threadRow`, `attachedWithin`, `pointer-drag`, `seeTouchTarget`, `shootInto`,
`scriptedTurns` builder, `fixtures/scratch-project`); a generic `scene-layout-probes.system.test.ts` (44 px,
overflow, focus ring over every phone scene); `packages/cli-testing` (`runCliIn`, `runMainIn`, `startCli`,
`spawnCli`, `serveCli`); one `eventually`; `Host.isAlive` everywhere. Also fix `web-serve` (Vite build inside a
unit test) and `leftovers/test/daemon-owner.test.ts` (daemon in the unit project).

Time saved (estimate from the tests' own boot comments, **not measured** ⚠): ≈230 cold dev-server boots removed
(a–f 54, g–p ≈91, q–z ≈84) at 20–62 s each ≈ **75–230 boot-minutes per full system run**, plus the ≈22 multi-boot
files sharing one session. Measure before/after with `verification/bench/` on one fleet host.

## 8. Open decisions (recommended pick named)

Every row is `OPEN` until the owner answers; the recommended pick is what the waves assume.

| #   | Question | Recommended pick | Status |
| --- | --- | --- | --- |
| D1  | Are threads/runs/agent-loop "core" for the chat surfaces? | **No special status**: each surface profile declares `requires.plugins: [threads, runs, agent-loop]`; apps import nothing; with them off the TUI/CLI show an "enable threads" next step (golden rule 1) | `OPEN` |
| D2  | `apps/tui` → `plugins/tui`? | **Keep `apps/tui` as a shell** (render, input, screen host); its CLI rows come from its manifest so `apps/cli` stops importing `apps/tui` | `OPEN` |
| D3  | REPL/chat/headless home | **New `plugins/chat-cli`** requiring agent-loop/threads/runs (keeps agent-loop surface-free); alternative: agent-loop `src/cli` | `OPEN` |
| D4  | Replay | **New `plugins/replay`** owning web player, TUI recorder, CLI command; `packages/replay` stays the library; fold `ui-control/replay-driver.ts` JSONL into it or write why two formats exist | `OPEN` |
| D5  | Discover home | **plugin-manager** (it owns every op); rename `plugins/discovery` (federation directory) to `directory` to end the name clash; fold `packages/discover-ui` in, exporting `./catalog` for the docs site (overrides the earlier "keep" verdict, §10.3) | `OPEN` |
| D6  | `capability-builtins` | **Delete**; per-surface sets become profile documents (overrides the earlier "keep" verdict, §10.3) | `OPEN` |
| D7  | Web island delivery | **One resolver**: shipped packages from the release chunk map derived from the distribution, installed ones prebuilt (`Island.path`); stop scanning `plugins/*` | `OPEN` |
| D8  | compute-docker vs compute-microvm `docker` engine | **Merge into compute-microvm**, delete compute-docker | `OPEN` |
| D9  | web-app's paired-servers half | **New `plugins/servers`** (servers.\*, add-machine, fleet-link, start-bar host) | `OPEN` |
| D10 | Exposure per operation (security surface, ~728 ids) | **Yes, wave 6 with a set-equality snapshot**, each move reviewed; deny by default | `OPEN` |
| D11 | observability | **Split into usage, decisions, tracing, health plugins** in wave 1c (alternative: one package with 4 entries, cheaper) | `OPEN` |
| D12 | docs/research weight | **Delete ≈55 MB of council artifacts outright** (jj keeps them) | `OPEN` |
| D13 | Evidence home | **Plugin `artifacts/`**; only shell-level claims stay in `apps/*/test` | `OPEN` |
| D14 | Questions board | **Stays in agent-loop for now**; revisit as a `questions` plugin after 2i | `OPEN` |

## 9. Execution strategy

1. **Roles.** Planner (this file, read-only). Executors: DeepSeek Flash, one chunk each, **each in its own jj
   workspace** (`jj workspace add ../<chunk-workspace> -r <wave base>`), editing only. Integrator: one per wave, own
   workspace, stacks the chunks in chunk order onto one line, applies the integrator-owned shared edits, runs `regen`
   and `fmt` once, and gates. Lead: runs the 0A scripts and pushes.
2. **No heavy checks on the lead's laptop.** Executors run nothing heavier than `ast-outline`/grep; every test and typecheck
   goes through `node --run test:remote -- unit <files>` / `-- typecheck` (fleet hosts from the untracked
   `.notrecode/test-workers.json`). Executor workspaces need no `node_modules` for editing; the integrator's workspace
   is the one installed (thread `setup.sh`) and fires `test:remote` per chunk revision. ⚠ verify `test:remote` can
   target a revision it did not check out; otherwise each executor workspace runs `setup.sh` (pnpm store hardlinks,
   no build).
3. **Each chunk ends with:** files touched ⊆ its list (integrator rejects extras), failing-first test, `features.json`
   proof rows inside the plugin, a guard allow-list shrink, a Conventional Commit with `Changelog:` line.
4. **One wave = one stacked line = one gate** (`checks.select` + tree guards, ≤ 3 min per AGENTS). Full unit project
   and `typecheck:all` run once on the fleet before the push; the bundled CLI is checked for waves 0, 1, 5, 6.
5. **One shared jj workspace for all executors? No.** jj snapshots the whole working copy into one `@`, so N writers
   interleave edits into one change that cannot be split or reverted per chunk; `fmt`, `regen` and codemods rewrite
   files another executor is mid-edit (silent stomps, no conflict marker); concurrent `jj` commands race on the
   working-copy snapshot and produce divergent operations; one executor's broken file reds everyone's checks.
   **Recommendation: one workspace per executor + one integrator workspace**; disjoint file lists per chunk;
   integrator-owned shared files; formatters/regen only in the integrator workspace; `jj workspace forget` +
   directory removal when a chunk lands (golden rule 13).

## 10. Absorbed from earlier plans

### 10.1 The composition plan

Written 2026-11-28, last chunk 2026-12-06.

Landed, and the base this plan builds on: chunk 1 inventory and guard (`tooling/composition/imports.ts`,
`test/boundary.test.ts`; `node tooling/composition/inventory.ts --markdown` regenerates the measured inventory and
`tooling/composition/dependencies.ts` the dependency classification, so neither is copied here); chunk 2 the
distribution file (`packages/runtime/distribution.json`, `tooling/composition/distribution.ts`); chunk 3 in part
(distribution layering, `UserProfiles.overlay` applies it first, loader tables); chunk 4 `dist/forge.json`
(`tooling/composition/forge.ts`: distribution hash, lazy graph, per-command closures; graph, boot and RSS measured on
cachyos in [forge-graph.md](../../apps/cli/bench/forge-graph.md), no change); chunk 5 the libSQL pilot
(`plugins/storage-libsql`, not shipped: +7–15 ms cold boot, 3–5× per statement in a transaction, 7.5 MiB native).

Rules kept: a boot reads a plugin's `contracts`/`builtin` subpaths and the generated CLI manifest to answer help and
dispatch without loading the plugin; a per-command closure falls back to the full profile when unknown, never silently
omitting a plugin; no performance claim without a measurement on a named host.

### 10.2 The CLI core split

Written 2026-12-06, owner decisions 2026-12-06 and 2026-12-07.

Decided and kept: S1 the bootstrap (what boots, explains itself and installs the rest) and S15 the offline set the
binary carries, both written as `distribution.json` `bootstrap`/`offline` lists (C1, built for the CLI, guarded by
`tooling/composition/core-split.allow.json` and `test/core-split.test.ts`); S2 a profile names each plugin by id, source
and range, resolved by an install and never by a boot (C2, built); S8 release terminals use Bun's PTY (C0, built); S12
startup no slower than today is a hard gate, sizes are a target. Owner S11 (2026-12-07): **no split**, the release stays
one binary, so packs, the pack load plan, `plugins sync` and the release split (C3–C6) are `REJECTED`
([31-deferred](../31-deferred.md#composition-manifests-and-the-loader-tables)). C0b's size breakdown is in
[binary-size.md](../../apps/cli/bench/binary-size.md). The research and council answers stay in
[cli-core-split-2026-12-06](../../research/cli-core-split-2026-12-06.md).

The plugin index of §2.2 is what "a small core that loads the plugins a profile names" becomes without packs: the
release still carries every first-party plugin, the profile decides which ones load.

### 10.3 The package half of repo-layout

Decided 2026-12-13.

The test for "package or plugin": a package is a plugin when it contributes a capability to the kernel (operations it
defines and implements, UI parts, a config Schema, a storage migration, a builtin entry the distribution loads); a
library others call (kernel, contracts, SDK, design tokens, a protocol) is a package even when it defines operation
contracts. Verdicts: `docklayout` is a plugin; `plugin-host`, `conformance`, `kernel`, `runtime`, `runtime-contracts`,
`agent-runtime-contracts`, `storage`, `transport`, `host`, `language-host`, `sdk`, `design`, `web-plugin`, `cli-plugin`,
`ui-control`, `replay`, `task-graph`, `fanout` stay packages. `capability-builtins` and `discover-ui` were "keep";
D6 and D5 propose deleting and folding them.

`docklayout` → `plugins/docklayout` (`DECIDED` 2026-12-13, lead; owner delegated) runs in wave 0 after S3 as a lead
script in a quiet window ([repo-layout §7](repo-layout.md#7-execution-method-one-script-one-quiet-window-pushed-by-the-lead)),
with the hand edits the move script cannot make, because `tooling/plugin-islands` and `apps/web/src/vite-config.ts`'s
`scannedSources` treat `plugins/*/src/ui` as island modules that must default-export an island while `docklayout`'s UI
modules are the shell's own components (the typecheck names it: `view-tables.ts`, `Property 'default' is missing`):

1. The directory move, the same script rule repo-layout Slice 1 uses.
2. `tooling/plugin-islands`: `docklayout`'s `src/ui` stays out of the island table (a shell-plugin exception).
3. `apps/web/src/vite-config.ts`: `scannedSources` names `plugins/docklayout/src/ui` in the shell set instead of the
   `packages/(?:discover-ui|docklayout|design|web-plugin)` alternation.
4. The budget path in `tooling/land-queue/land-git.sh`, `tooling/land/gates.ts`, `tooling/land-line/{classify,set-budgets}.sh`
   becomes `plugins/docklayout/test/bundle-size.ts`, and the fleet copies are redeployed.

One home for a plugin's builtin entry (was repo-layout Slice 4.2/4.3) is wave 1; `packages/sdk/src/local.ts`'s own copy
of the capability list goes with D6.

### 10.4 Open items carried over

| #   | Item | From | Status |
| --- | --- | --- | --- |
| A1  | Check F5 against the forge: every per-command boot set is covered by its command's `forge.json` closure plus the runtime loader table; help, `plugins`, a custom profile, dynamic discovery and an `unknown` closure (full profile) keep their behaviour. Becomes a check on the plugin index (§2.2 step 3) | composition chunk 4 | `OPEN` |
| A2  | The compiled binary carries `forge.json` (Bun compiles the bundle only; the manifest sits beside it in `dist/`); with the index, the embedded default-profile index replaces it | composition chunk 4 | `OPEN` |
| A3  | Forge a custom distribution end to end (`--distribution <file>` through regen and build) | composition chunk 4 | `OPEN` |
| A4  | Regression gate: `apps/cli/bench/forge-graph.ts` reports, it does not fail; the budget is S12's (startup no slower than today) | composition chunk 4 | `OPEN` |
| A5  | A distribution names its storage drivers in code (`runtimeProfile({ storageDrivers })`), not as data, so the CLI cannot select libSQL; becomes a manifest/profile field with wave 0.M | composition chunk 5 | `DEFERRED` ([31-deferred](../31-deferred.md#composition-manifests-and-the-loader-tables)) |
| A6  | libSQL driver options: a remote database (`libsql://`, token as `secret:ALIAS`) needs a `storage.libsql` section | composition chunk 5 | `OPEN` |
| A7  | Verification debt CF2: another engine family running the plugins' SQL (libSQL speaks SQLite) | composition chunk 5 | `DEFERRED` |
| A8  | Rest of C1: MCP, web and TUI boot with only the bootstrap set; a generated command of a missing plugin names the install, not `plugins enable`; `plugins list` shows "not installed", not "settings only"; the bootstrap alone still carries 18 packages | CLI core split C1 | `OPEN` |
| A9  | C7: migrate `distribution.json` so `core`/`bootstrap`/`offline` and the default profile are one profile document per surface (folds into D6 and §2.2 step 6) | CLI core split C7 | `OPEN` |
