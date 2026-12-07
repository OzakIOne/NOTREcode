> Status (2026-11-29): **In progress**. Landed: A, B, C, D, K and O's Mermaid fences (§7 lists the evidence per chunk).
> The F-shaped app views (Skills, Memory, Instructions) landed as `apps/web` islands, which is not proof that the public
> API or plugin ownership landed; D's `Island` source is what F and I now move them behind.

# plugin-ui: plugins contribute visible UI through a public API, without crowding the shell

Planner: p-plugin-ui, 2026-11-27. Base `main@origin` = `de89f9e4` (read at `agent-p-plugin-ui`, removed at the end).
Inputs: `.tmp/qa-web-2026-11-26.md` (R3, scenarios B and D, "Plugin contributions with no view"), `~/dev/dshfiles/plugins/@dshfiles/*`.
Related plans: `ui-parity.md` (W1–W5 put views in `apps/web/src/web/views/islands/`; W3 Skills/Memory/Instructions not
landed yet: see open question 1), `effect-ui.md`, `settings-forms.md`, `panel-nav.md`.

## 1. Goal

User, 2026-11-27: "It's weird that most maocode plugins only add operations (⌘K) and Settings tabs, not visible UI.
dshfiles plugins add lots of UI. I expected we would do the same, without overwhelming the UI of course."

Done means:
1. Every enabled built-in with user-facing state has a view of its own (table §4), owned by its plugin package.
2. A plugin, first-party or third-party, contributes an Effect UI view (panel, Settings section, slot item) through
   `contributeUi`, with no line in `apps/web` (PRINCIPLES 1: "First-party plugins get no privileged extension API").
3. The shell stays calm: a fixed small rail, everything else reachable but folded, the user picks what is pinned.

## 2. Findings

### 2.1 maocode extension points today (main `de89f9e4`)

| Point | Where | Who can add | State |
|---|---|---|---|
| `contributeUi` → `ui.contributions` (`PanelKind`, `SlotItem`) | `packages/docklayout/src/contracts.ts:53-95` | any plugin (public) | works; 15 plugins use it |
| `UiSource.Module` (prebuilt ES module, `default(api: PluginUiApi)`, Foldkit view) | `packages/docklayout/src/sources.ts:21-97`; served by `serve-ui.ts` (`ui.module`) | any plugin | works (presence, server-clients, agent-loop, webmcp, leftovers, artifacts, agent-plan, agent-presets, inbox, project-checks). Hand-written JS, untyped, no Effect UI |
| `UiSource.Frame` (sandboxed `srcdoc` iframe, `postMessage` invoke filtered by grants) | `sources.ts:158-253` | any plugin | **dead**: page CSP `script-src 'self' data:` (`plugins/web-app/src/route.ts:24`) blocks the inline script; task-collab, compositions, backlog Ready, agent-mail, members are blank |
| `UiSource.Builtin` (id resolved from the shell's lazy imports) | `sources.ts:276`; `apps/web/src/web/plugin-ui.ts:46` passes `builtins: {}` | nobody (empty table) | unused |
| Shell slots drawn | `main.ts:1290-1301` `shellSlots`: `thread.header.actions`, `settings.sections`, `sidebar.sections`, `statusbar.items`, `thread.composer.accessories`, `palette.actions`, `timeline.card:<tool>`, `timeline.tool.meta`, `timeline.turn.footer` | any plugin, via `SlotItem` | drawn only when filled (`filled`, `main.ts:1304`) |
| Effect UI islands | `apps/web/src/web/effect-ui/islands.ts` (8 entries: workspaces, processes, health, backup, activity, invite, checkpoints, team); components in `apps/web/src/web/views/islands/*` | **apps/web only** | the richest UI path (Effect UI + `@effect/ui-kit` + `design/common.ts`) is closed to plugins |
| Palette | `shell-actions.ts:442` (`islandActions(islands)`) + every exposed op as a generated form + `palette.actions` slot | islands: app; ops/slot: any plugin | plugin `PanelKind`s get **no** "Open X" row (QA R3.1) |
| Group ⋯ "New …" menu | `packages/docklayout/src/view.ts:670` `registry.kinds()` | every registered kind | the only way to reach 5 of 6 plugin panels |
| Rail | `packages/docklayout/src/view.ts:870-960`: the left dock group's panels, from `layout.ts:68` `defaultLayout` (threads, usage, traces) | user by drag only | no "pin to rail" choice, no plugin default |

### 2.2 Is the islands registry a rule-1 violation?

Yes. PRINCIPLES 1: "First-party plugins get no privileged extension API." The 8 island views are views of plugins
(processes, workspace-jj, checkpoints, team, activity, …) but live in `apps/web`, typed against app-private modules
(`KernelClient` in `apps/web/src/web/kernel-client.ts`, `IslandParams`/`IslandEvents` in `effect-ui/island.ts`,
`design/common.ts`, `ui/button-classes.ts`). A third-party plugin can only ship untyped Foldkit JS (`Module`) or a
dead iframe (`Frame`). Disabling `processes` still leaves "Open Processes" in the palette (islands ignore the
enabled list). Cause: the island contract (`IslandModule`, `IslandParams`, `KernelClient`) has no public package.

### 2.3 dshfiles: contribution kinds (124 plugins, `ctx.slots.register({ name, … }, Component)`)

1. Main pages: `sidebar.panellist` (glyph + label, order) + `main` (the page body). ~23 plugins.
2. Right-pane tabs: `sidebar.right.pane.tab` (+ `.tab.title`, `.tab.menu.item`), `ctx.sidebarRightTabs.register`.
3. Thread header: `conversation.session.header.actions` / `.utilities`.
4. Composer: `conversation.input.dock`, `.input.right`, `.input.plan`, `.input.permission`, `.composer.context`, `.composer.dock`.
5. Message renderers: `tool.call.toolview`, `conversation.user.text.node` (inline references), `conversation.chat.turnTail`, `conversation.chat.assistant-actions`, `conversation.approval.detail`.
6. Settings: `settings.section`, `settings.general.item`, `settings.onboarding`, `settings.models.footer`.
7. Sidebar foot / status: `sidebar.footer.above`, `sidebar.footer.action`, `sidebar.toggle.badge`.
8. Overlays and notifications: `shell.overlay` (dialogs, toasts), `workspace.toast`.
9. Row items: `sidebar.session.row.leading|trailing|hover`, `sidebar.workspaces.session.row.action`, `contextMenu.*`.
10. Shortcuts, input triggers (`@`/`/` sources), `commandUi`.

The calm part: `thread-sidebar/src/destinations.ts:1-45`. "Plugins do not add rail entries." The rail is a fixed list
of 8 destinations (Threads, Inbox, Land, Work, Agents, Observe, Knowledge, Settings); each plugin page is mapped to a
destination section (`DestinationSections` registry); an unmapped page lands in Settings › Other pages, so nothing is
unreachable. Rail badges come from a page's glyph (`badgeFromPanel`). `sidebar-catalog.ts` lets the user file any page
in a sidebar folder.

10 representative examples:
1. `memory/src/client-entry.tsx:31,73-74` — inline user-text reference + `sidebar.panellist` + `main` page.
2. `backlog/src/client-entry.tsx:379` — Backlog page; also `shell.overlay`, user-text node.
3. `ai-accounts/src/client.tsx:364` — pages + `conversation.composer.usageCost`, `turnUsageCost`, `settings.models.footer`, `sidebar.footer.above`.
4. `agent-plan/src/client-entry.tsx` — `conversation.input.plan`, `.input.activity`, `.composer.context`.
5. `preview/src/client.tsx` — `conversation.session.header.actions` + right-pane tab.
6. `html-render/src/client-entry.tsx`, `test-runs/src/client.tsx` — `tool.call.toolview` renderers.
7. `turn-summary` — `conversation.chat.turnTail`.
8. `onboarding/src/client.tsx:155` — `settings.onboarding` + "Getting started" page.
9. `secret-catalog`, `annotations`, `workbench` — `shell.overlay`.
10. `workspace-nav` — `sidebar.workspaces.session.row.action`, `contextMenu.icon`.

## 3. Contribution model

### 3.1 Public island API (PRINCIPLES 1)

1. New public package `@maocode/web-plugin` (`packages/web-plugin`): `KernelClient` tag, `IslandParams`, `IslandEvents`,
   `IslandModule`, the island design helpers now in `apps/web/src/web/design/common.ts` + `ui/button-classes.ts`
   (moved, re-exported from the old paths so nothing else changes). Depends on `effect`, `@effect/ui`, `@effect/ui-kit`,
   `@maocode/design`, `@maocode/transport` (types). Never on `apps/web`.
2. New `UiSource` variant: `Island { module: string }` (in `contracts.ts`). `module` is a package export specifier
   (`@maocode/processes/ui/processes`). Its module default-exports an `IslandModule`.
3. Resolution in the web (`apps/web/src/web/plugin-ui.ts`): a generated table
   `apps/web/src/web/plugin-islands.gen.ts` = `{ '<specifier>': () => import('<specifier>') }` built from every
   workspace plugin's `package.json` `exports` keys matching `./ui/*` (generator `tooling/plugin-islands/main.ts`,
   checked by a test that the table is fresh). Bundled plugins: Vite code-splits each one, so nothing loads at boot.
   Third-party (not bundled): same `Island` source, but the module is a prebuilt ESM read through `ui.module` and
   imported with `@effect/ui`/`effect` injected as an import map entry (chunk H; open question 3).
4. A `PanelKind`/`SlotItem` with an `Island` source mounts through the existing `islandMount`/island host. The shell's
   `islands.ts` shrinks to zero app-owned entries once chunks D–F move them.
5. Enabled-state: plugin contributions vanish with the plugin (they come from `ui.contributions`); app islands today
   do not — moving them fixes "Open Processes" with processes disabled.

### 3.2 Calm shell: progressive disclosure

1. **Rail budget: 6 pinned items max**, left dock. Default pinned: Threads, Inbox, Work (backlog board), Usage, Traces
   (+ Settings in the foot). New `PanelKind` field `home: 'rail' | 'more' | 'settings'` is the plugin's *suggestion*;
   the shell honours `'rail'` only for the default set, never auto-pins a newly enabled plugin.
2. **"More" (one rail button, `⋯ Views`)**: a grouped list of every unpinned panel kind, grouped by a plugin-declared
   `group` (dshfiles' destinations, reduced: Work, Knowledge, Agents, Observe, Admin). Each row: open, and a pin toggle.
3. **User control**: pin/unpin from the More list, the rail item's context menu ("Unpin"), and Settings › Plugins
   (per plugin: "Show in rail"). Stored in the layout document (per device) as `pinned: ReadonlyArray<kind>`, so
   presets carry it. A pinned kind of a disabled plugin is hidden, not removed.
4. **Palette**: every `PanelKind` gets an "Open <title>" row automatically (fixes QA R3.1). This is the zero-cost
   discovery path and never counts against the budget.
5. **Slots budget**: `thread.header.actions` max 3 visible items, rest in a header `⋯` (overflow by `rank`);
   `statusbar.items` max 3; an item renders nothing (no pill) when it has nothing to say ("Plan unavailable" must not
   render). Message renderers (`timeline.card:*`) and composer actions are contextual, so no budget, but one row each.
6. **Settings**: a vertical section list grouped like More (fixes the 11-tab overflow, QA B3); a plugin's section sits
   in its group.
7. **Lazy**: contributions list at boot is data only; island code loads on first show (already true for islands and
   `Module`). A test pins that no `plugins/*/ui` chunk is in the boot graph (`bundle-budget.test.ts`).
8. **Badges, not panels, for attention**: a `PanelKind` may declare `badge: '<query op id>'` returning `{ count }`; the
   rail/More row shows it (Inbox unread, Reviews pending, Goals stalled). That is how a plugin asks for attention
   without a pinned slot.

## 4. Gap table (enabled built-ins on alex)

Priority: P0 = visible breakage or the user's top complaint; P1 = state the user manages often; P2 = occasional;
P3 = nice to have. "Group" = More/Settings group.

| Plugin | Today | Should contribute | Why | Pri |
|---|---|---|---|---|
| task-collab | Tasks panel (Frame, blank) | panel (Work), Island | Frame dead (CSP) | P0 |
| compositions | Operations panel (Frame, blank) | panel (Work), Island | Frame dead | P0 |
| backlog | Ready work (Frame, blank) + Board | panel Board+Ready (Work, rail default), badge ready count | Frame dead; Board overflows | P0 |
| agent-mail | Agent messages (Frame, blank) | panel (Agents), badge unread | Frame dead | P0 |
| members | Settings › Members (Frame, blank) | settings section (Admin), Island | Frame dead | P0 |
| agent-presets | header picker, denied | thread-header item (fix `@ui` exposure) | red "!" for the owner | P0 |
| agent-plan | header "Plan unavailable" | thread-header item, hidden when no plan; composer accessory "current step" | dead pill | P0 |
| skills | ⌘K forms | panel (Knowledge): list, show, import, remove | users manage skills often | P1 |
| memory | ⌘K forms | panel (Knowledge): search, list, note, forget; message renderer for `memory.*` tool calls | core agent feature, invisible | P1 |
| inbox | `inbox.watch` only | panel (rail default) + badge; notification (web push exists) | "what needs me" has no home | P1 |
| goals | watch chip | panel (Work): list, status, stall; thread-header chip when a goal runs | goals invisible | P1 |
| mcp | none | settings section (Tools): servers, status, tools, reconnect | config only today | P1 |
| triggers | "Wake me when…" | panel (Work): list + remove; header icon stays | can create, cannot see/remove | P1 |
| reviews | review card | panel (Work) + badge pending | pending reviews unfindable | P1 |
| runs | Traces "Inspect run" by id | panel (Observe): runs list → open trace | only by typing an id | P1 |
| instructions | none | settings section (Knowledge): effective instructions per project | "why does the agent do X" | P2 |
| policies | config only | settings section (Admin): approval rules | approvals only via config | P2 |
| processes, workspace-jj, checkpoints, health, backup, activity, team, invites | app islands | same views, moved into their plugins (`Island` source) | rule 1 | P2 (no user-visible change) |
| references | none | panel (Knowledge) + composer action "attach reference" | | P2 |
| prompt-stash | none | composer action (stash/restore) | composer feature by nature | P2 |
| decisions | none | panel (Knowledge) | | P2 |
| watchtower | none | status chip (only when alerting) + panel (Observe) | | P2 |
| self-improve | none | panel (Observe) proposals list | | P3 |
| agent-runtimes | none | settings section (Agents): runtimes + health | | P2 |
| secret-stores | none | inside Settings › Secrets (one section, not a new tab) | | P3 |
| sessions | onboarding | palette only | | P3 |
| participants | presence | none (presence covers it) | | — |
| code-intel | none | message renderer for its tool results | | P3 |
| doctor | Health "Run doctor" | none (Health owns it) | | — |
| web-tools, tools | none | message renderers (`timeline.card:web.fetch` etc.) | tool output readability | P3 |
| docklayout | menu | palette only (presets) | | — |
| drafts | panel + "Share as draft" under every bubble | keep panel; move "Share as draft" into the message `⋯` | noisy (QA) | P2 |
| presence, server-clients, triggers, delegation, artifacts, usage, tracing, budgets, ai-accounts, plugin-manager, config, leftovers, secrets, webmcp | present | keep; Budgets/Accounts into Settings groups | | — |

## 5. Chunks (ranked by user impact; disjoint files)

Executor brief: `.agents/skills/plan-and-delegate/references/executor-brief.md`; workspace
`node tooling/agent-workspace/main.ts <name>`, then `pnpm install --offline --frozen-lockfile`. One jj revision per chunk.

Traps for every view chunk (AGENTS.md): works at 390 px with 44 px targets and keyboard only (writing-plugins 5); a
new panel kind ships a test opening two instances with independent state (writing-plugins 7); desktop + phone
screenshots with `MAOCODE_SCREENSHOTS=1` next to the feature (golden rule 9); YumCSS tokens only (architecture 9);
every error names a recovery (writing-plugins 4). Island views are Effect UI per `effect-ui.md` (strangler); slots
and the shell stay Foldkit.

### A. Frames render (P0; unblocks 5 views today) — files: `plugins/web-app/src/route.ts`, `plugins/web-app/test/route.test.ts`, `packages/docklayout/src/sources.ts` (frameBody only), new `apps/web/test/plugin-frame.system.test.ts`

1. Reproduce: system test opens the Tasks panel (⋯ › New Tasks) and asserts the frame body has text, and `pageErrors`
   has no CSP refusal. Fails before.
2. Fix (pick in this order, report which): serve each Frame page from its own URL (`/ui/<plugin>/<path>`, same origin,
   `sandbox="allow-scripts"` keeps the opaque origin) so `script-src 'self'` covers it, instead of `srcdoc`. Do not add
   `'unsafe-inline'` to the page CSP.
3. `route.test.ts`: add a case loading a Frame route with its own CSP header.
Trap: the frame must stay opaque-origin (no `allow-same-origin`); grants check in the page stays.

### B. Panel kinds in the palette + header/status budget (P0) — files: `apps/web/src/web/shell-actions.ts`, `apps/web/test/shell-actions.test.ts`, `packages/docklayout/src/view.ts` (slot overflow only), `packages/docklayout/test/slots.test.ts` (new or existing)

1. `shell-actions.ts`: every registered `PanelKind` (not only islands) yields "Open <title>"; test with a fake registry.
2. `view.ts` slot rendering: `thread.header.actions` and `statusbar.items` draw the first 3 by order, the rest in an
   overflow `⋯` menu. Unit test with 5 items.
3. Out of scope here: the agent-plan/agent-presets fixes (chunk C).

### C. Dead header items (P0) — files: `packages/runtime/src/exposure.ts` (`uiOperations`), `plugins/agent-plan/ui/pinned-step.js`, `plugins/agent-presets/ui/preset-picker.js`, their tests

1. Add `agentPresets.list`, `profiles.list` to `uiOperations` (check `exposure.test.ts` lists).
2. `pinned-step.js`: render nothing when there is no plan (no "Plan unavailable").
3. Browser proof: header of a fresh thread shows no red "!" and no dead pill.

### D. Public island API + `Island` source (P1; foundation) — files: new `packages/web-plugin/**`, `packages/docklayout/src/contracts.ts` (UiSource), `packages/docklayout/src/sources.ts` (Island case), `apps/web/src/web/plugin-ui.ts`, new `apps/web/src/web/plugin-islands.gen.ts`, new `tooling/plugin-islands/main.ts`, `apps/web/src/web/effect-ui/island.ts` (re-export), `apps/web/src/web/design/common.ts` (re-export), `knip.jsonc`, tests

1. §3.1 steps 1-4. Move, then re-export from the old paths (no caller edits).
2. Prove it with ONE move: `processes` island → `plugins/processes/src/ui/processes.ts`, export `./ui/processes`, the
   plugin's `contributeUi` declares `PanelKind { id: 'processes', source: { _tag: 'Island', module: '@maocode/processes/ui/processes' } }`,
   and its line leaves `islands.ts`.
3. Tests: generator freshness test; `bundle-budget.test.ts` still green (no plugin UI in the boot chunk); system test:
   with processes disabled, the palette has no "Open Processes".
Traps: `@maocode/web-plugin` must not import `apps/web`; Foldkit `h.submodel` duplicate slotId when two island hosts
share a boundary (see `islands.ts` Health comment) — mount each via `viewIn`.

### E. Rail budget, More list, pin choice (P1) — files: `packages/docklayout/src/model.ts`, `update.ts`, `view.ts` (rail section only; serialize with B if same executor), `packages/docklayout/src/contracts.ts` (`home`, `group`, `badge` on PanelKind — coordinate with D: D lands first), `apps/web/src/web/layout.ts`, `packages/docklayout/test/panels.test.ts`, new `apps/web/test/rail-more.system.test.ts`

1. §3.2 steps 1-3, 8. `pinned` in the layout document (bump document version with an upgrade that pins the current
   left-dock kinds, so no user loses a rail item).
2. Test: 10 kinds registered, default pinned 5; More lists the other 5 grouped; pin one → rail has 6; pin a 7th → refused with a notice.

### F. Skills + Memory + Instructions views, plugin-owned (P1) — files: `plugins/skills/src/ui/**`, `plugins/memory/src/ui/**`, `plugins/instructions/src/ui/**`, each plugin's `plugin.ts` contributeUi hunk + `package.json` exports, tests per view

After D. Replaces ui-parity W3 (open question 1). Views per ui-parity §4 items 5, 6, 11. Panel group Knowledge.

### G. Work group: Inbox, Goals, Triggers, Reviews, Runs (P1) — files: `plugins/{inbox,goals,triggers,reviews,runs}/src/ui/**` + their `plugin.ts`/`package.json` hunks

After D (and E for badges). Split into 2 executors: (inbox, reviews, runs) and (goals, triggers).

### H. Third-party Island modules (P2) — files: `packages/docklayout/src/serve-ui.ts`, `sources.ts` (Island via `ui.module`), `apps/web/index.html` import map, `plugins/web-app/src/route.ts` (CSP), example plugin under `examples/` or `plugins/*/test/fixtures`

A non-bundled plugin's prebuilt ESM imports `effect`/`@effect/ui` through an import map to the shell's own chunks.

### I. Move remaining app islands into plugins (P2) — workspaces, checkpoints, health, backup, activity, team, invite: one executor per 2-3, after D.

### J. Settings vertical groups (P2) — `apps/web/src/web/main.ts` settings tab hunk (lead) + new `apps/web/src/web/views/settings-nav.ts`. Coordinate with settings-forms.

## 5b. Pick from dshfiles (user, 2026-11-27: "see which parts seem relevant to pick; we don't want to bloat our mao UI")

Paths are `~/dev/dshfiles/plugins/@dshfiles/<dir>`. The bloat test is: does it fix something the QA report or daily
use hits, and can it stay hidden until it is needed? "Have" means maocode already does it
(file named). Other plans that own an item are named, and this plan adds no chunk for them.

| Area | dshfiles feature (dir) | Verdict | Reason |
|---|---|---|---|
| Shell | three-column AppFrame (`frame-layout`) | skip | docklayout already is the frame |
| Shell | docking workbench (`workbench`) | skip | have: `packages/docklayout` |
| Shell | browser-like main tabs, pin, preview (`main-tabs`) | skip | docklayout groups are tabs; a second tab bar is bloat |
| Shell | right pane tabs (`sidebar-right`) | skip | docklayout right dock |
| Rail | fixed destinations + page→section map, unmapped → Settings › Other (`thread-sidebar/src/destinations.ts`) | adapt | the calm rule behind §3.2 (groups, More list); no 8-item rail |
| Sidebar | project-scoped thread groups (`thread-sidebar`) | adapt | one flat list today; grouping by project is collapsible, so it adds no noise |
| Sidebar | row hover actions + context menu: rename, archive, fork (`thread-sidebar` `sidebar.session.row.*`, `workspace-nav` `contextMenu.*`) | adopt | QA C3: rename needs a hand-typed UUID; no row menu |
| Sidebar | content search over threads (`session-search`) | adapt | `threads.search` exists with no box in the list |
| Sidebar | notification history page (`thread-sidebar`) | skip here | `notifications.md` owns it |
| Palette | app-wide palette + action registry (`command-palette`) | skip | have: `views/palette.ts` |
| Keys | layered shortcuts + `?` sheet (`shortcuts`) | skip here | `onboarding.md` chunk G owns it |
| Feedback | confirm/prompt dialogs and toasts as a contract for every plugin (`dialogs`) | adapt | archive has no undo or toast (QA C4); plugins have no confirm primitive. Toasts only, one at a time |
| Settings | VS Code-style shell with search and plugin settings (`settings-shell`) | adapt | 11 tabs overflow (QA B3); folded into chunk J (vertical groups + search) |
| Settings | per-page "owned" settings (`settings-models`, `settings-subagent`, `settings-web-search`) | skip | perf forks of DSH pages, no new UI |
| Transcript | viewport-only mounting (`chat`) | adapt, measure first | only if a 500-turn thread measures slow; no speculative virtualization |
| Transcript | mermaid fences (`mermaid-diagrams`) | adapt | have it only in the artifacts card (`plugins/artifacts/ui/render-card.js`); markdown fences don't render. Lazy, zero cost until a fence shows |
| Transcript | markdown (part of `chat`) | adapt | `apps/web/src/web/markdown.ts` lacks tables and links; models answer in tables all the time |
| Transcript | tool start/duration (`tool-meta`) | skip | have: `plugins/agent-loop/ui/tool-meta.js` |
| Transcript | turn summary line (`turn-summary`) | skip | have: `plugins/agent-loop/ui/turn-footer.js` |
| Transcript | HTML card (`html-render`) | skip | have: artifacts render-card |
| Transcript | test results card (`test-runs`) | skip | have: `plugins/project-checks/ui/results-card.js` |
| Transcript | plan card, step N of M, pinned current step (`agent-plan`) | adapt | have a broken pill (chunk C); a plan card is the readable form of a run |
| Transcript | changed-files card + image preview (`deliverables`, `image-preview`) | adapt | a coding agent's main output has no view; one card per turn, collapsed |
| Transcript | one scrollable per-thread diff, marked as viewed (`diffs-review`, `diff-viewed`) | adapt | workspaces diff is a raw `<pre>`; review is the core coding loop |
| Transcript | undo/redo last turn (`session-undo`) | adapt | `checkpoints.rewind` exists; a turn-footer "Undo" is one button, not a panel |
| Transcript | question form with HTML previews (`user-questions`, `tool-ask-user`) | skip | have: question card; HTML previews are rare |
| Transcript | image gallery, keyboard lightbox (`attachment-gallery`) | skip | rare; open the image in a new tab |
| Transcript | element-linked UI annotations (`annotations`) | skip | niche, heavy |
| Composer | `@` files/threads + `/` commands engine (`input-trigger`, `mentions`, `rich-composer`) | adopt | no `@` or `/` today; table stakes in every harness the watchtower tracks |
| Composer | model + effort + fast picker (`model-effort-picker`, `model-selection`) | adapt | ⚠ the model chip shows no effort (grep found none); add effort to the chip's popover, no new chip |
| Composer | per-turn cost + quota (`ai-accounts` `conversation.chat.turnUsageCost`, `composer.usageCost`) | adapt | cost per turn on the turn footer line; no composer chip |
| Composer | drag-reorder queue (`queue-reorder`) | skip | rare |
| Composer | `/btw` side chat (`btw`) | skip | Branches › fork covers it; another pane is bloat |
| Composer | prompt snippets (`prompt-stash`) | skip here | gap table row (composer action) |
| Panels | usage, traces, activity timeline, agent messages, backlog, schedule, secrets, background jobs | skip | have, or in the gap table (§4) |
| Panels | "what the agent can use here": tools, skills, MCP, memory (`agent-toolkit`, `capabilities-hub`) | adapt | folded into chunk F as the Knowledge group's landing list; no separate hub |
| Panels | Monaco editor (`editor`), terminal (`sidebar-terminal`), jj graph (`jujutsu`), browser preview (`preview`), whiteboard, agentsview, resource packs, conversation cleanup | skip | heavy or niche; preview is `browser.md`'s |
| Remote | host chip, remote thread view (`multi-host`) | skip here | `remote-visibility.md` |
| Phone | PWA, pairing QR (`pwa`, `phone-pairing`, `phone-access`) | skip | have: `apps/web/src/web/install.ts`, `plugins/pairing` |
| Infra | `shared-streams`, `hmr-gate`, `ui-styles`, `shared-runtime`, `plugin-ui`, `component-gallery`, `plugin-guide` | skip | not user UI; have `gallery.ts` |

### Ranked picks (adopt/adapt) → chunks K–S

| Rank | Pick | Chunk | Why first |
|---|---|---|---|
| 1 | thread row actions + inline rename + toast with undo | K | daily, QA-proven breakage |
| 2 | `@`/`/` composer triggers | L | every prompt |
| 3 | changed-files card + diff review with viewed marks | M | the coding loop's output |
| 4 | markdown tables/links + lazy mermaid fences | O | every answer |
| 5 | thread list grouped by project + search box | N | many threads → findability |
| 6 | plan card + pinned step | P | run legibility |
| 7 | "Undo turn" in the turn footer | Q | cheap, reuses checkpoints |
| 8 | turn cost on the footer, effort in the model chip | R | small, informative |
| 9 | viewport mounting | S | only if measured slow |

Settings search → J; toolkit landing → F.

File overlaps with §5: `packages/docklayout/src/contracts.ts` (D, E, L) and `sources.ts` (A, D, K step 3) are shared.
Order: A → D → E → L for `contracts.ts`; K step 3 (`api.toast`) lands after D. Everything else in K–S is disjoint.

### K. Thread row actions + toast (adopt) — files: `apps/web/src/web/views/thread-list.ts`, `thread-list-helpers.ts`, new `apps/web/src/web/ui/toast.ts`, new `apps/web/test/thread-row-actions.system.test.ts`; lead adds the toast host hunk to `main.ts`

1. Row `⋯` (hover/focus, always on phone) + context menu: Rename (inline input, Enter/Esc), Fork, Archive, Open to the side.
2. Archive → toast "Archived · Undo" (5 s, `threads.unarchive`), and closes the archived thread's open tab (QA C4).
3. Toast: one at a time, `role=status`, also exposed as `api.toast` on `PluginUiApi` (`packages/docklayout/src/sources.ts`, 1 field).
4. Test: rename from the row shows in the open tab title too (QA C4 "tab keeps the old title").

### N. Thread list by project + search (adapt) — same executor as K, second revision (same files)

Project headers (collapsible, state in the list's panel state), a search box calling `threads.search` (debounced, in URL
per global rule "filters in the URL" when deep links land). Depends on threads carrying `project` (QA C: web threads
have `project: null`: report, don't fix here).

### L. Composer `@` and `/` (adopt) — files: `packages/docklayout/src/contracts.ts` (new slot `thread.composer.triggers`, data: `{ trigger: '@'|'/', source op id }`), `apps/web/src/web/views/shared-composer.ts`, new `apps/web/src/web/views/composer-trigger.ts`, `plugins/threads/src/plugin.ts` (`@thread` source), `plugins/workspace-jj/src/plugin.ts` or the files plugin (`@file` source), tests

1. Port the engine's token targeting from `input-trigger` (MIT, keep provenance per `adopt-from-reference`).
2. Sources are operations a plugin declares (rule 1/3), so the TUI can reuse them. `/` lists exposed ops + skills.
3. Keyboard only works; 44 px rows on phone. Inserted token is plain text the agent loop already resolves (check first; else report).

### M. Changed-files card + diff review (adapt) — after D. Files: `plugins/checkpoints/src/ui/**` (island: per-thread diff panel, viewed marks in panel state), `plugins/checkpoints/src/plugin.ts` contributeUi (`timeline.turn.footer` item "N files changed" opening the panel), `plugins/checkpoints/package.json`, tests

Unified diff rendering: reuse whatever `workspaces-component.ts` uses, upgraded once to a hunk view; no Monaco.

### O. Markdown tables, links, mermaid fences (adapt) — files: `apps/web/src/web/markdown.ts`, its test, new lazy `apps/web/src/web/markdown-mermaid.ts`

Tables and `[text](url)` (`rel=noopener`, http/https only). **DECIDED:** adopt Pele's split `pele/lazy` API (t3code
`fcb20e49a`, Pele v1.8.0, MIT) for closed transcript Mermaid fences only. Adapt t3code's isolation: disable links and
images, render locally, and show the result in the existing iframe with scripts and network disabled. Keep source on
failure. Do not port the React viewer or move the artifact renderer in this change. The bundle-budget test pins the
renderer outside the first load.

### P. Plan card (adapt) — same executor as C (same `plugins/agent-plan/ui/**`), after it. `timeline.card:todo_write` (or the plan op's tool name) card with step N of M and per-step timing.

### Q. Undo turn (adapt) — `plugins/checkpoints/ui/undo-turn.js` (new file, `timeline.turn.footer` item on the LAST finished turn only, confirm, `checkpoints.rewind`). Same executor as M, after it.

### R. Turn cost + effort (adapt) — `plugins/agent-loop/ui/turn-footer.js` (cost segment, from `turns.summary` if it carries cost, else report), `apps/web/src/web/views/picker.ts` (effort row, only for routes that declare efforts).

### S. Viewport mounting (adapt, gated) — `apps/web/src/web/timeline.ts` / `views/thread-view.ts`. First a `bench/` script on a 500-turn thread; implement only if it shows a real cost, numbers in the revision body.

## 6. Do NOT touch

`VISION.md`, `plans/14-gap-audit.md` (vision-sync owns them), `apps/web/src/web/main.ts` except the hunks named for the
lead in J, `packages/docklayout/src/update.ts` while panel-nav chunks A–C are in flight (E waits for them).

## 7. Progress

Checked against the code on 2026-11-29, not against the chunk order: a chunk counts as landed only when the files it
names exist and their test runs.

| Chunk | Status | Evidence |
|---|---|---|
| A. Frames render | landed | `plugins/web-app/src/route.ts:153` (`/ui/frame/<plugin>/<path>`, own URL, no `srcdoc`), `apps/web/test/served-frames.system.test.ts` |
| B. Panel kinds in the palette + slot budget | landed, `5b9fc7e2d` | `apps/web/src/web/shell-actions.ts:200` (`registry.kinds()` in the palette, `supersededKinds` drops the duplicate rows), `packages/docklayout/src/view.ts:1193` (first three by rank, the rest in `⋯`), tests `apps/web/test/shell-actions.test.ts`, `packages/docklayout/test/slots.test.ts` (5 ranked items), screenshots `apps/web/public/screenshots/*-panel-palette-*` |
| C. Dead header items | landed | `profiles.list` and `agentPresets.list` in `packages/runtime/src/exposure.ts:475,536`; `plugins/agent-plan/ui/pinned-step.js:85` renders `Plan…` with no plan, the error chip names its retry |
| D. Public island API + `Island` source | landed | `packages/web-plugin/src/{island,design,params,client}.ts`, `tooling/plugin-islands/main.ts` with generated `apps/web/src/web/plugin-islands.gen.ts`, `packages/docklayout/src/contracts.ts:43` (`Island`); the proof move `plugins/processes/src/ui/processes.ts` left `apps/web/src/web/effect-ui/islands.ts` |
| E. Rail budget, More list, pin choice | open, blocked on questions 2 and 5 | no `home`/`group`/`badge` on `PanelKind` (`packages/docklayout/src/contracts.ts`), no `pinned` in the layout document |
| F. Skills + Memory + Instructions, plugin-owned | app islands only | `apps/web/src/web/views/islands/{skills,memory,instructions}-component.ts`; no `plugins/{skills,memory,instructions}/src/ui` |
| G. Work group: Inbox, Goals, Triggers, Reviews, Runs | not started | no `plugins/{inbox,goals,triggers,reviews,runs}/src/ui` |
| H. Third-party island modules | not started | no import map in `apps/web/index.html` |
| I. Move remaining app islands into plugins | not started; D's seam is ready | `islands.ts` still lists workspaces, side-chat, health, backup, activity, invite, checkpoints, approval-mode, review, portals, members |
| J. Settings vertical groups | not started | no `apps/web/src/web/views/settings-nav.ts` |
| K. Thread row actions + toast | landed | `apps/web/src/web/ui/toast.ts`, used by `apps/web/src/web/views/thread-list-component.ts`, `apps/web/test/thread-row-actions.system.test.ts` |
| L. Composer `@` and `/` | not started, blocked on question 7 | no `apps/web/src/web/views/composer-trigger.ts` |
| M. Changed-files card + diff review | not started | no `plugins/checkpoints/src/ui` |
| N. Thread list by project + search | not started (K's executor, second revision) | — |
| O. Markdown tables, links, Mermaid fences | part: Mermaid fences only, `260a41a9d` | `apps/web/src/web/markdown-mermaid.ts`; `apps/web/src/web/markdown.ts` has no table or link block yet |
| P. Plan card | not started | `plugins/agent-plan/ui/` holds only `pinned-step.js` |
| Q. Undo turn | not started (after M) | no `plugins/checkpoints/ui` |
| R. Turn cost + effort | not started | — |
| S. Viewport mounting | not started, gated on a `bench/` number | — |

**Resume here (2026-11-29):** B is landed and green — `pnpm exec vitest run packages/docklayout/test/slots.test.ts
apps/web/test/shell-actions.test.ts` passes 9 tests. Do not redo it. The next chunk that needs no owner answer is **G**
(panels for Inbox, Goals, Triggers, Reviews, Runs), then **F** and **I** as moves behind D's `Island` seam, which change
no user-visible behavior; G's badges and E wait on the rail and pin questions below.

## Lead decisions

## Open questions

1. ui-parity W3 plans Skills/Memory/Instructions as `apps/web` islands. Cancel W3 in favour of F (plugin-owned) so no
   view has to move twice?
2. Rail default set: Threads, Inbox, Work, Usage, Traces — or Usage/Traces into More (Observe) and keep the rail at 3?
3. Third-party islands (H): import map sharing the shell's `effect` chunk ties plugins to the shell's exact `effect`
   version. Accept (same as dshfiles' shared runtime), or keep third-party on `Module`/`Frame` only?
4. `Frame` fix (A): own URL per frame page vs. a per-frame CSP nonce. The plan prefers own URL; confirm.
5. Pins per device (layout document) or per user (synced like presets)?
6. §5b: is any "skip" one you want (Monaco editor, terminal, main tabs, `/btw`)? Each was skipped for weight, not value.
7. L: should `/` list every exposed operation (hundreds) or only skills + a curated set, with ⌘K for the rest?

## From the UI kit and slot review (folded 2026-12-07)

The kit-and-slots review built S1 (`slotCatalog`, enforced by `apps/web/test/slot-catalog.test.ts`) and S2/S5/S9; what is
still open lives here rather than in a second plan.

1. **S7, the overflow half.** A slot's `when` clause landed; the strip has no overflow behaviour yet, so the eighth item
   in a slot either wraps or hides. It lands with B's header/status budget.
2. **S12, cross-plugin parts (owner decision).** A plugin exports `./ui-parts` (pure view functions and classes, no
   `KernelClient`); a second plugin using one declares the dependency, and a part used by two moves into
   `@maocode/web-plugin` (rule of two). Runtime sharing is S4's slot host, and a `tooling/` check refuses a `ui-parts`
   module importing `@maocode/web-plugin/client`.
