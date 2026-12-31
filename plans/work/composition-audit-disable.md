---
work: plan
id: dsab7r42
workstream: rcjhw814
short: Disable
audience: internal
---

# What still works with a plugin off

27 December 2026 · 2sm4rc77 · disable slice · main at `1e0f62c51510`

**All 147 single-switch and ten pair configurations booted on eve.** Status and plugin listing worked in every case. The three configurations with Threads off refused `threads list` and offered generic help. The probe found no other command failures. It does not establish that the web, TUI and MCP still work for every switch.

The largest measured single loss was Threads (435 of 1,085 registered operations), followed by Runs (272). Together they left 590. No pair lost an operation beyond the union of its two single losses. The most actionable smaller loss was Decide taking all 12 Plans operations with it, including list and get.

**Three command-only IDs are a separate gap.** Applying the same built-in switch to ACP, Chat or Headless makes configuration invalid and blocks unrelated reads. These are outside the 147 supported switches.

## First three repairs, in order of user impact

| Rank | Verified loss and evidence | Smallest repair | Can a tree rule catch it? |
| --- | --- | --- | --- |
| 1 | A person trying to switch off Chat as described at `plugins/cli-chat/README.md:13` cannot use the built-in switch. The command exists (`apps/cli/src/contributed-loaders.gen.ts:30`), yet this setting blocks even Status. ACP and Headless behave the same. `packages/runtime/src/builtins.ts:330` rejects these unknown IDs. | Give command-only contributions a real switch through the same catalog and honor it before loading the command. Keep rejection of genuinely unknown IDs. Document the supported path and test recovery. | Compare generated CLI owners with switchable IDs and explicitly declared distribution-only commands. Test an off command alongside unrelated reads. |
| 2 | Turning off Decide removes Plans, including reading existing plans. `plugins/plans/src/builtin.ts:29` requires Decide globally even though `plugins/plans/src/condition-probes.ts:164` already returns Unavailable for a judge with no provider. Models off also drops Plans through this edge. | Move the requirement to the Judge condition. Preserve the refusal when no judge can answer. Test list, get and a non-judge step with Decide absent. | Flag hard edges whose only call already checks availability. A runtime test must verify that a missing judge never passes a gate. |
| 3 | Spaces disappears with either Drafts or Artifacts off. `plugins/spaces/src/builtin.ts:7,20` promises tree browsing yet prevents loading it. `plugins/spaces/test/dependency.test.ts:13` proves tree reads work in isolation. `plugins/spaces/src/plugin.ts:291,307` already gates bodies and media separately. | Keep normal provider selection on enable, but honor an explicit off by using the existing per-operation checks. Preserve the refusal to remove pages whose media cannot be released (`plugins/spaces/test/media.test.ts:68`). | Pair tests of missing dependencies with a distribution boot. A source scan alone cannot prove the behavior. |

These measurements predate the repairs below. The scratch tables retain the original results.

## Other edges worth narrowing

The runtime removes dependents transitively when an explicitly disabled requirement cannot be loaded (`packages/runtime/src/builtins.ts:263–301`). Plugin Manager predicts the cascade separately (`plugins/plugin-manager/src/manager.ts:685–698`, `anatomy.ts:64–86`). A hard edge can therefore make a plugin's own fallback unreachable. The graph below lists every direct requirement. Unflagged edges have no demonstrated alternative here.

| Evidence level | Edge and loss | Smallest repair and check |
| --- | --- | --- |
| Verified | With Threads off, `threads list --json` returns `unknown_command` and points to group help and the guide. Neither hint names the switch. See `apps/cli/src/cli.ts:1025,1419–1423` and the existing recovery path in `apps/cli/src/off-plugin.ts:29–34`. | Resolve the exact generated verb's owner before treating the verb as a typo. Use the existing refusal with `notre plugins enable threads`. Keep typo handling for undeclared verbs. | Check generated verb ownership mechanically. Assert the hint on this exact command and a misspelled neighbor in `apps/cli/test/plugins-command-state.test.ts:119`. |
| Standalone test | Checkpoints → Runs. Manual checkpoints already work with `eachTurn` false (`plugins/checkpoints/test/checkpoints.test.ts:226`). The manifest at `plugins/checkpoints/src/builtin.ts:22` disables them too. | Gate the turn hook at `plugins/checkpoints/src/plugin.ts:138` on Runs. Report when automatic snapshots are unavailable. Test both settings. |
| Source | Watchtower → Runs. The scanner explicitly works alone (`plugins/watchtower/src/plugin.ts:56`). The weekly run is bundled with it at `builtin-plugins.ts:21` under `builtin.ts:22`. | Load the weekly member only with Runs. Test a manual report. Check bundled integrations for unconditional external contributions. |
| Source | PR Steward → Triggers. `plugins/pr-steward/src/builtin.ts:17` also removes the manual check recommended in `plugin.ts:201`. | Keep manual checking. Refuse scheduling alone and test its recovery hint. |
| Source | Invites → Participants. `plugins/invites/src/builtin.ts:23` prevents the explicit guest-name fallback at `plugin.ts:1051,1123`. | Make names optional. Test unnamed guests. Keep all membership, identity and authorization checks. |
| Source | Swarm → Usage. `plugins/swarm/src/builtin.ts:22` removes coordination even though both usage reads are optional in `plugin.ts:359,382`. | Verify the existing unknown-cost path before removing the edge. Never infer zero spend or bypass a budget. A behavior test is required. |
| Source | CLI REPL → `tools-core` (`plugins/cli-repl/src/builtin.ts:17` and package manifest). The catalog switch is `tools` (`plugins/tools-core/src/builtin.ts:36`). The closure skips unknown targets. File suggestions already tolerate absence (`plugins/cli-repl/src/repl-loop.ts:497`). | Treat tools as optional for the REPL, with an enable hint for shell commands at line 1125. Reject unresolved built-in IDs in a distribution tree rule, allowing explicitly external requirements. |

### Suspected only

| Hard edge | Why investigate and smallest safe experiment | Guard |
| --- | --- | --- |
| Artifacts → Threads (`plugins/artifacts/src/builtin.ts:25`) | Attachment observers are conditional at `plugin.ts:1060`. Try retaining unscoped storage while refusing thread media reads at lines 794, 820 and 920. | Exercise ownership and private-file checks before weakening the edge. |
| Codemode → Models (`plugins/codemode/src/builtin.ts:17`) | The sandbox and API are separate from the model decorator (`plugin.ts:43–63`). Mount only the decorator conditionally. | Test API discovery and permission checks with no model. |
| Agent Mail → Runs (`plugins/agent-mail/src/builtin.ts:48`) | Run lookup already falls back at `plugin.ts:195`. Verify direct thread delivery with wake disabled, and refuse run addresses at line 1086. | Test both recipient types. |
| Paired Servers → Threads (`plugins/paired-servers/src/builtin.ts:22`) | The thread contributions are conditional at `plugin.ts:365–369`. Try retaining the server directory alone. | Test server listing with local threads absent. |
| Notification Routing → Threads (`plugins/notification-routing/src/builtin.ts:20`) | Preference reads and quiet hours at `plugin.ts:604–610` may survive. Keep unsupported audience resolution closed at `packages/runtime-contracts/src/notifications.ts:213`. | Test preference reads and that no notification leaks to an unresolved audience. |
| Budgets → Usage (`plugins/budgets/src/builtin.ts:17`) | Hooks already use `whenLoaded` at `plugin.ts:188–217`. Explore read-only access to definitions, never silent budget enforcement without metering. | Runtime refusal test required. |
| Invites → Web App and Web Auth (`plugins/invites/src/builtin.ts:23`) | Investigate preserving list and grant removal. The fixture at `plugins/invites/test/harness.ts:48` omits both. `invites.test.ts:469` verifies access is revoked before session cleanup fails. | Keep granting and session-sensitive writes closed. Test each omission independently. |
| Agent Browser and Browser Use → Threads (`plugins/agent-browser/src/builtin.ts:30`, `plugins/browser-use/src/builtin.ts:31`) | Archive and purge hooks are conditional at the respective `plugin.ts:128` and `plugin.ts:111`. Retain diagnostics only until another owner can guarantee cleanup. | A tree rule can flag optional hooks alongside a hard edge. Test lifecycle and isolation separately. |

### A provider can disappear while the caller remains

With Agent Loop or Models off, the registry lost `agent.run` but retained `workflows.run`. Workflows explicitly requires that operation (`plugins/workflows/src/builtin.ts:16`, `contracts.ts:60`). The plugin closure checks plugin IDs, while operation requirements also feed the manager’s caller list (`plugins/plugin-manager/src/manager.ts:695`). Registration alone leaves execution unknown. Test a refusal before creating a workflow and name the missing provider. A graph rule can enumerate these cases for every operation requirement without declaring every surviving caller broken.

## Existing proof by surface

- **CLI** — `apps/cli/test/narrow-boot.test.ts:152,258,343` covers retry on incomplete reads and avoiding duplicate writes. `narrow-boot.system.test.ts:146–152` counts plugin loads. Neither measures every explicit disable. `minimal-install.system.test.ts:83–119` checks help, doctor, offline prompting and a profile turning off already optional entries. `plugins-command-state.test.ts:66,119,187` checks guided refusals. `plugins-enable-manager-off.test.ts:7–11` covers core recovery and `status-plugins-off.test.ts:79` checks Models plus Inbox.
- **Web** — `apps/web/test/plugin-islands.test.ts:107,124` distinguishes a missing optional read from a denied island. The existing browser probe opens the served page (`verification/src/plugin-off/probe.ts:397–408`).
- **TUI and MCP** — `apps/tui/test/models-off.test.ts:73–86` and `pairing-off.test.ts:51` cover specific absences. The existing matrix starts an MCP stdio server and a TUI at `verification/src/plugin-off/probe.ts:284,332`.
- **Breadth** — `plans/work/any-plugin-off.md:19–24,64` records 96 historical rows and a 12-row rerun. `verification/src/plugin-off/matrix.ts:74–86` selects five CI rows and lists no accepted failures. `verification/test/plugin-off.system.test.ts:24–28` checks those rows. This is historical or source evidence. The new probe exercises server startup and local CLI only.

## How to read the measurements

On eve, run `2f8ff1bbc3353a06` used one temporary unit driver in 16 sequential batches of up to ten cases, with a 12-second limit per case. Each case wrote only the named off switches in a new scoped home, booted the CLI server profile on loopback port 0 with a fresh owner token, enumerated `Kernel.operations`, closed that scope, then ran `status --json`, `threads list --json` and `plugins list --json` locally against that same home via `runCliIn`. Success means the runtime layer acquired and the registry answered. It does not show that each operation has an implementation or that a remote client connected. The probe records failures as data. The runner's exit code alone proves nothing about individual cases.

The baseline registered 1,085 operations. A prefix count measures IDs that disappeared relative to that baseline. A dash means no disappeared ID. Hooks, UI items and command-only functionality can still disappear. A passing CLI row means all three commands succeeded and the requested switches read disabled. A refusal with “help only” gives a command to inspect syntax but no command to restore the plugin. None of the success cases required a recovery message.

The two graph columns come from `enabledBuiltinIds` with `cliCatalog` and all CLI capabilities available (`apps/cli/src/profile.ts:71–85`). The solo calculation starts with 84 enabled entries and sharing false. The all-enabled calculation sets every switch on except the named ones, without starting optional services. These are projections. The measured server has a human token, which can activate sharing (`packages/runtime/src/sharing.ts:23`). In particular, Comments and Invites lose operations in the measurements despite being off in the solo projection. Explicitly disabling a dormant plugin tests that the configuration boots, without demonstrating a transition from active use.

The 150 directories in `plugins/` are not 150 runtime IDs. `tools-core` ships as `tools` and `web-preferences` as `web`. Processes and Secret Stores each supply two entries, and `ui-host` is in `packages/runtime-contracts/src/ui-host-builtin.ts`. The observability and tui directories only contain artifacts. The optional storage driver is selected separately (`plugins/storage-libsql/README.md:8`). The three command packages below are outside the runtime graph.

### Additional cases on eve

Run `9e87039f1a695a5f` compared explicit opt-ins with the same configuration missing one provider. In each successful boot below, all three commands worked. The feature remained configured but read `settings-only`. The three invalid configurations identify a limitation of this switch path. They do not prove that no other distribution mechanism exists.

| Setting | Boots · registered IDs | Loss | Next step |
| --- | --- | --- | --- |
| acp off | no | InvalidConfig, all three reads fail | lists valid IDs only |
| cli-chat off | no | InvalidConfig, all three reads fail | lists valid IDs only |
| cli-headless off | no | InvalidConfig, all three reads fail | lists valid IDs only |
| Spaces on, Drafts off | yes · 1,071 vs 1,107 | all 22 Spaces operations | — |
| Spaces on, Artifacts off | yes · 1,071 vs 1,107 | all 22 Spaces operations | — |
| PR Steward on, Triggers off | yes · 1,034 vs 1,091 | all six PR Steward operations | — |
| Codemode on, Models off | yes · 986 vs 1,087 | both Codemode operations | — |
| Manual checkpoints only, Runs off | yes · 813 vs 1,085 | all four checkpoint operations | — |

The CLI packages also declare dependencies outside the runtime graph. `plugins/cli-chat/package.json:29` and `plugins/cli-headless/package.json:34` name the REPL, agent loop, threads and runs. Whether removing those packages from a distribution still permits independent CLI entry points needs a distribution test.

The scratch driver, raw measurements, and report generator are in `.tmp/disable/2026-12-27/` in the audit workspace. The initial calibration was discarded because the empty server token list prevented even the baseline from starting. No live installation was used.

## Surface checks after the repairs

Measured on eve at `81e912af1ec5`. The first ten switches are the largest measured drops in registered operation IDs in the original singles table (435 through 52). The remaining six cover all three repairs. For Drafts and Artifacts the probe explicitly enabled Spaces. Every cold row used a fresh scratch home, one explicit off switch and the existing plugin-off probes. The baseline had no off switch.

Chromium loaded the bundled server on a loopback ephemeral port. A pass required connection, no page exception and a visible palette after the keyboard shortcut. The terminal probe started the source TUI in a PTY and waited for `● idle`. MCP counts are from the bundled stdio server's `tools/list`. These checks do not exercise every command or invoke the listed tools.

Cold run `417aa8f2d02b8063` recorded every row and every enable command succeeded. The driver later failed by parsing plain text from an extra Threads command as JSON after the CLI refused to disable Threads with dependents. Run `c3f46c1dc9cf476b` checked Threads with an explicit switch and repeated AI Accounts in three new homes. With AI Accounts off the page connected four times, but the palette opened only twice. The first-visit probe below explains the miss.

Live run `cd8dc3e9a27b84bc` asked each running scratch server to disable the switch with dependents before opening a fresh page. Plugin Manager refused self-disable, so its live page cannot establish behavior with it off. All other disable requests returned HTTP 200. The harness did not independently read back the running switch. Recovery used the CLI after shutdown. All enable commands returned success.

| Switch | Web cold / live | Terminal cold | MCP tools cold |
| --- | --- | --- | ---: |
| baseline | pass / — | idle | 11 |
| threads | pass / pass | idle | 5 |
| runs | pass / pass | idle | 9 |
| tools | pass / pass | idle | 11 |
| models | pass / pass | idle | 11 |
| workspace | pass / pass | idle | 11 |
| agent-loop | pass / pass | idle | 11 |
| ai-accounts | palette 2/4 / pass | idle | 11 |
| members | pass / pass | idle | 11 |
| plugin-manager | pass / refused | idle | 11 |
| web-auth | pass / pass | idle | 11 |
| acp | pass / palette missed | idle | 11 |
| cli-chat | pass / palette missed | idle | 11 |
| cli-headless | pass / pass | idle | 11 |
| decide | pass / pass | idle | 11 |
| drafts | pass / pass | idle | 11 |
| artifacts | pass / palette missed | idle | 11 |

All pages connected without a reported page exception. No surface needed an opening repair. A missed shortcut leaves usability uncertain. The probe did not test a second shortcut in the same page.

### Bundle and catalog

In `417aa8f2d02b8063`, bundled ACP, Chat and Headless each disabled successfully, left status readable, refused the command with exit 2 and the correct enable command, then appeared enabled after recovery. In `c3f46c1dc9cf476b`, disabled `threads list` named `notre plugins enable threads`. A misspelled switch left status readable and failed enable with exit 1.

The test boot index matched in `12db3617ce50173c` but the CLI placement snapshot was stale. Generator comparison `532fb6b800232f46` showed only Drafts moving after Federation Discovery. Both generators passed `--check` in `de7732fde17b06ad` with that ordering (`6ed50185`). The browser and bundle runs preceded this generated reorder. Scratch drivers and logs are in `.tmp/surfaces/2026-12-27/`.

### First visit and tree edits

The cold AI Accounts case in `ce7f7e418d56943a` showed the shell handling Ctrl+K and mounting the palette input before a new document replaced it. In `7c28af96d69ead3a` the probe waited for navigation to `?setup` and reproduced that sequence. A fresh owner session can connect before the first-visit check finishes (`plugins/plugin-manager/src/ui/setup-first-visit.ts`). The matrix now sets `web.setupOpens` to `never` in its scratch config while preserving explicit off switches. No product shortcut changed. The original measurements above remain for comparison.

On eve, `7eb53862a53aeeaf` opened the palette without a setup navigation in all four cases (cold AI Accounts, live ACP, Chat and Artifacts). Plugin Manager explicitly said it could not disable itself. The matrix unit test went from red `b10095ceb76283a3` to green `b8ca85a8f2db11fb`. Traces and drivers are in `.tmp/surfaces/2026-12-27/`.

Spaces revision `2258fe8c` lets people remove empty spaces, move pages and rename pages with Drafts off. Removing a nonempty space still checks Drafts before releasing media. The dependency and media tests went from three failures in `c01b9a740c482df8` to seven passes in `0d067e994ca2787f`.

## Open verification

- [x] 2sm4rc77 · Run the stack handover. Eve e40f7fcdb4218c6c on ef2309a5 found an extra export and three obsolete composition exceptions. Moved command lookup out of the thin guard and removed the exceptions. CLI command and import tests passed in 68002ec5123e593d after 98bc9b015c9372b5 caught the catalog import. ^dsa7hnd2
- [x] 2sm4rc77 · Refresh the selected surface checks and recovery. Cold 417aa8f2d02b8063, repeat c3f46c1dc9cf476b and live cd8dc3e9a27b84bc above. ^dsa7srf2
- [x] 2sm4rc77 · Exercise command switches, status with a typo, disabled Threads guidance, Plans without Decide and Spaces without Drafts or Artifacts. Eve unit runs 09406b65b6e792e3 → 6763d4d209136d22 (6830f04e), 42d38734e424fa3c → 7916221a667e73e4 (4493a4db), a9b4118725eea428 → f93dc76bd34cb638 (Spaces revision containing this record). ^dsa7next
- [x] 2sm4rc77 · Verify bundle switches and generated tables. See bundle evidence above and 6ed50185, green de7732fde17b06ad. ^dsabnd77
- [x] 2sm4rc77 · Trace and isolate first-visit navigation in the palette probe. Four cases passed in 7eb53862a53aeeaf. ^dsapkt77

- [x] 2sm4rc77 · Manual checkpoints with Runs off. The turn hook uses whenLoaded. plugins/checkpoints/test/checkpoints.test.ts covers create and rewind with eachTurn omitted and false, plus automatic snapshots with Runs on. ^dsedge01
- [x] 2sm4rc77 · Watchtower scans and reports without Runs. The built-in failed to load before the fix. Weekly contributions now use `whenLoaded` and schedule registration checks for `runs.body`. Proof in `plugins/watchtower/test/watchtower.test.ts` (offline scan and report) and `runs.test.ts` (schedule and recovery). ^dsedge02
- [x] 2sm4rc77 · PR Steward checks a changed PR manually without Triggers and names prSteward.check. plugins/pr-steward/test/pr-steward.test.ts passed all six cases. ^dsedge03
- [x] 2sm4rc77 · Without Participants the guest name is null, the recovery hint is present and the grant stays on one thread. plugins/invites/test/invites.test.ts passed 25 cases. ^dsedge04
- [x] 2sm4rc77 · Swarm finishes three scripted tasks without Usage and reports null usage and first-call evidence. plugins/swarm/test/start.system.test.ts passed five cases. ^dsedge05
- [ ] 2sm4rc77 · Check the REPL tools-core identifier against the tools switch before correcting its manifest. Start after the first three repairs, pending a focused provider-off test. ^dsedge06
- [ ] 2sm4rc77 · Test unscoped Artifacts storage without Threads before narrowing observers. Start after the first three repairs, pending a focused provider-off test. ^dsedge07
- [ ] 2sm4rc77 · Test Codemode without Models before separating its model decorator. Start after the first three repairs, pending a focused provider-off test. ^dsedge08
- [ ] 2sm4rc77 · Verify direct Agent Mail delivery without Runs before changing wake behavior. Start after the first three repairs, pending a focused provider-off test. ^dsedge09
- [ ] 2sm4rc77 · Check Paired Servers without Threads before separating thread contributions. Start after the first three repairs, pending a focused provider-off test. decided: A — drop the threads requirement in the manifest plus one provider-off test. ^dsedge10
- [ ] 2sm4rc77 · Read notification preferences without Threads before relaxing routing dependencies. Start after the first three repairs, pending a focused provider-off test. ^dsedge11
- [ ] 2sm4rc77 · Check budget reads without Usage while keeping enforcement fail-closed. Start after the first three repairs, pending a focused provider-off test. ^dsedge12
- [ ] 2sm4rc77 · Verify invite listing and revocation without Web App or Web Auth while keeping grants protected. Start after the first three repairs, pending a focused provider-off test. ^dsedge13
- [ ] 2sm4rc77 · Check Agent Browser and Browser Use without Threads before separating cleanup hooks. Start after the first three repairs, pending a focused provider-off test. ^dsedge14
- [ ] 2sm4rc77 · Exercise workflows.run without agent.run and require a recovery hint before work starts. Start after the first three repairs, pending a focused provider-off test. ^dsedge15

## Scratch results

### Singles

| Switch off | Boot · ops | Lost operation IDs by prefix (count) | CLI · next step |
| --- | ---: | --- | --- |
| activity | yes · 1083 | activity 2 | pass · — |
| advisor | yes · 1085 | — | pass · — |
| agent-browser | yes · 1085 | — | pass · — |
| agent-loop | yes · 1016 | agent 31, agents 9, context 1, questions 19, threads 7, turns 2 | pass · — |
| agent-mail | yes · 1081 | agents 4 | pass · — |
| agent-plan | yes · 1083 | todos 2 | pass · — |
| agent-presets | yes · 1075 | agentPresets 10 | pass · — |
| agent-runtimes | yes · 1085 | — | pass · — |
| agent-toolkit | yes · 1084 | toolkit 1 | pass · — |
| agents | yes · 1079 | agents 6 | pass · — |
| ai-accounts | yes · 1017 | accounts 42, agent 9, harness 16, releases 1 | pass · — |
| annotations | yes · 1076 | annotations 9 | pass · — |
| artifacts | yes · 1071 | artifacts 14 | pass · — |
| assist | yes · 1084 | assist 1 | pass · — |
| backlog | yes · 1085 | — | pass · — |
| backup | yes · 1080 | installation 5 | pass · — |
| best-of | yes · 1085 | — | pass · — |
| branch-map | yes · 1083 | branchMap 2 | pass · — |
| browser-use | yes · 1085 | — | pass · — |
| bubblify | yes · 1085 | — | pass · — |
| budgets | yes · 1085 | — | pass · — |
| cache | yes · 1085 | — | pass · — |
| carrier-iroh | yes · 1085 | — | pass · — |
| carrier-lan | yes · 1085 | — | pass · — |
| catch-up | yes · 1083 | catchUp 2 | pass · — |
| chat-bridge | yes · 1085 | — | pass · — |
| chat-discord | yes · 1085 | — | pass · — |
| chat-slack | yes · 1085 | — | pass · — |
| checkpoints | yes · 1081 | checkpoints 4 | pass · — |
| cli-repl | yes · 1085 | — | pass · — |
| cloud-sessions | yes · 1085 | — | pass · — |
| code-intel | yes · 1075 | code 10 | pass · — |
| code-viewer | yes · 1082 | viewer 3 | pass · — |
| codemode | yes · 1085 | — | pass · — |
| comments | yes · 1080 | comments 5 | pass · — |
| compositions | yes · 1073 | compositions 10, operations 2 | pass · — |
| compute | yes · 1085 | — | pass · — |
| compute-hetzner | yes · 1085 | — | pass · — |
| compute-local | yes · 1085 | — | pass · — |
| compute-microvm | yes · 1085 | — | pass · — |
| compute-ssh | yes · 1085 | — | pass · — |
| config | yes · 1056 | agents 6, config 14, profiles 9 | pass · — |
| decide | yes · 1071 | decide 2, plans 12 | pass · — |
| decisions | yes · 1084 | decisions 1 | pass · — |
| delegation | yes · 1066 | agent 2, delegation 16, workflows 1 | pass · — |
| diagrams | yes · 1085 | — | pass · — |
| disk | yes · 1076 | disk 9 | pass · — |
| docklayout | yes · 1077 | docklayout 8 | pass · — |
| doctor | yes · 1084 | installation 1 | pass · — |
| drafts | yes · 1071 | drafts 14 | pass · — |
| drop | yes · 1085 | — | pass · — |
| dsh-compat | yes · 1085 | — | pass · — |
| evals | yes · 1085 | — | pass · — |
| external-hooks | yes · 1085 | — | pass · — |
| fabric | yes · 1085 | — | pass · — |
| federation | yes · 1085 | — | pass · — |
| federation-discovery | yes · 1085 | — | pass · — |
| fleet | yes · 1085 | — | pass · — |
| fork-sync | yes · 1081 | fork 4 | pass · — |
| goals | yes · 1071 | goals 14 | pass · — |
| guards | yes · 1075 | guards 10 | pass · — |
| handoff | yes · 1082 | handoff 2, threads 1 | pass · — |
| health | yes · 1082 | health 3 | pass · — |
| host-monitor | yes · 1072 | harness 1, host 10, peers 2 | pass · — |
| host-open | yes · 1081 | host 4 | pass · — |
| inbox | yes · 1061 | inbox 16, notifications 5, notify 3 | pass · — |
| inspect | yes · 1085 | — | pass · — |
| instructions | yes · 1083 | instructions 2 | pass · — |
| integration-queue | yes · 1056 | integrations 7, landing 22 | pass · — |
| invites | yes · 1067 | invites 18 | pass · — |
| keep-awake | yes · 1082 | keepAwake 3 | pass · — |
| launcher | yes · 1085 | — | pass · — |
| leftovers | yes · 1063 | leftovers 22 | pass · — |
| mcp | yes · 1062 | events 3, mcp 13, tools 7 | pass · — |
| members | yes · 1024 | invites 18, members 15, orgs 18, threads 10 | pass · — |
| memory | yes · 1067 | memory 18 | pass · — |
| models | yes · 986 | agent 31, agents 9, context 1, decide 2, models 16, plans 12, questions 19, threads 7, turns 2 | pass · — |
| multiplayer | yes · 1085 | — | pass · — |
| notification-os | yes · 1085 | — | pass · — |
| notification-routing | yes · 1078 | notifications 6, notify 1 | pass · — |
| notreui | yes · 1077 | notreui 8 | pass · — |
| paired-servers | yes · 1077 | servers 3, web 5 | pass · — |
| pairing | yes · 1085 | — | pass · — |
| participants | yes · 1058 | invites 18, participants 9 | pass · — |
| plans | yes · 1073 | plans 12 | pass · — |
| plugin-manager | yes · 1033 | installation 7, onboarding 4, packs 6, plugins 25, presets 7, sharing 3 | pass · — |
| policies | yes · 1085 | — | pass · — |
| pools | yes · 1085 | — | pass · — |
| portals | yes · 1085 | — | pass · — |
| pr-steward | yes · 1085 | — | pass · — |
| presence | yes · 1085 | — | pass · — |
| processes | yes · 1058 | processes 20, terminal 7 | pass · — |
| processes-supervisor | yes · 1084 | processes 1 | pass · — |
| project-checks | yes · 1085 | — | pass · — |
| project-scripts | yes · 1082 | projectScripts 3 | pass · — |
| projects | yes · 1084 | projects 1 | pass · — |
| prompt-stash | yes · 1085 | — | pass · — |
| references | yes · 1085 | — | pass · — |
| relay | yes · 1085 | — | pass · — |
| replay | yes · 1085 | — | pass · — |
| reviews | yes · 1066 | envelopes 5, reviews 14 | pass · — |
| runs | yes · 813 | agent 33, agents 13, approvals 2, checkpoints 4, context 1, delegation 16, envelopes 5, goals 14, inbox 16, integrations 7, landing 22, notifications 5, notify 3, plans 12, questions 19, reviews 14, runs 51, threads 7, triggers 17, turns 2, wake 1, watchtower 7, workflows 1 | pass · — |
| secret-sharing | yes · 1085 | — | pass · — |
| secret-stores | yes · 1077 | secrets 8 | pass · — |
| secret-vaults | yes · 1085 | — | pass · — |
| secrets | yes · 1081 | secrets 4 | pass · — |
| self-improve | yes · 1075 | improve 10 | pass · — |
| server-clients | yes · 1079 | clients 3, server 3 | pass · — |
| sessions | yes · 1073 | sessions 12 | pass · — |
| share-links | yes · 1085 | — | pass · — |
| side-chat | yes · 1082 | threads 3 | pass · — |
| skill-bench | yes · 1085 | — | pass · — |
| skills | yes · 1076 | skills 9 | pass · — |
| spaces | yes · 1085 | — | pass · — |
| starters | yes · 1084 | starters 1 | pass · — |
| swarm | yes · 1085 | — | pass · — |
| tailscale | yes · 1085 | — | pass · — |
| task-collab | yes · 1085 | — | pass · — |
| team | yes · 1085 | — | pass · — |
| terminal | yes · 1078 | terminal 7 | pass · — |
| themes | yes · 1085 | — | pass · — |
| thread-notify | yes · 1081 | threads 4 | pass · — |
| thread-titles | yes · 1085 | — | pass · — |
| threads | yes · 650 | agent 33, agents 13, annotations 9, artifacts 14, catchUp 2, checkpoints 4, comments 5, context 1, delegation 16, envelopes 5, goals 14, handoff 2, inbox 16, integrations 7, invites 18, landing 22, members 15, messages 3, notifications 11, notify 4, orgs 18, plans 12, presence 1, projects 9, questions 19, reviews 14, servers 3, thread 2, threads 64, triggers 17, turns 2, vcs 27, wake 1, web 5, workflows 1, workspaces 26 | threads list refused · help only |
| timestamps | yes · 1085 | — | pass · — |
| toolchain | yes · 1082 | toolchain 3 | pass · — |
| tools | yes · 960 | approvals 2, code 10, fs 17, integrations 7, landing 22, projects 2, shell 8, thread 2, vcs 27, workspace 2, workspaces 26 | pass · — |
| tracing | yes · 1085 | — | pass · — |
| triggers | yes · 1034 | agent 2, delegation 16, goals 14, triggers 17, wake 1, workflows 1 | pass · — |
| tui-mcp | yes · 1081 | tui 4 | pass · — |
| tunnel | yes · 1085 | — | pass · — |
| tweet-context | yes · 1085 | — | pass · — |
| ui-host | yes · 1077 | ui 8 | pass · — |
| ui-kit | yes · 1085 | — | pass · — |
| usage | yes · 1068 | usage 17 | pass · — |
| vision | yes · 1085 | — | pass · — |
| watchtower | yes · 1078 | watchtower 7 | pass · — |
| web | yes · 1085 | — | pass · — |
| web-app | yes · 1067 | invites 18 | pass · — |
| web-auth | yes · 1033 | invites 18, web 34 | pass · — |
| web-tools | yes · 1081 | web 4 | pass · — |
| webmcp | yes · 1085 | — | pass · — |
| whiteboard | yes · 1085 | — | pass · — |
| workflows | yes · 1084 | workflows 1 | pass · — |
| workspace | yes · 999 | integrations 7, landing 22, projects 2, thread 2, vcs 27, workspaces 26 | pass · — |
| workstream | yes · 1056 | workstream 29 | pass · — |
| workstream-github | yes · 1085 | — | pass · — |

### Ten pairs

| Switch off | Boot · ops | Lost operation IDs by prefix (count) | CLI · next step |
| --- | ---: | --- | --- |
| threads+agent-loop | yes · 650 | agent 33, agents 13, annotations 9, artifacts 14, catchUp 2, checkpoints 4, comments 5, context 1, delegation 16, envelopes 5, goals 14, handoff 2, inbox 16, integrations 7, invites 18, landing 22, members 15, messages 3, notifications 11, notify 4, orgs 18, plans 12, presence 1, projects 9, questions 19, reviews 14, servers 3, thread 2, threads 64, triggers 17, turns 2, vcs 27, wake 1, web 5, workflows 1, workspaces 26 | threads list refused · help only |
| models+inbox | yes · 962 | agent 31, agents 9, context 1, decide 2, inbox 16, models 16, notifications 5, notify 3, plans 12, questions 19, threads 7, turns 2 | pass · — |
| web-app+web-auth | yes · 1033 | invites 18, web 34 | pass · — |
| workspace+checkpoints | yes · 995 | checkpoints 4, integrations 7, landing 22, projects 2, thread 2, vcs 27, workspaces 26 | pass · — |
| mcp+codemode | yes · 1062 | events 3, mcp 13, tools 7 | pass · — |
| plugin-manager+config | yes · 1004 | agents 6, config 14, installation 7, onboarding 4, packs 6, plugins 25, presets 7, profiles 9, sharing 3 | pass · — |
| runs+threads | yes · 590 | agent 33, agents 13, annotations 9, approvals 2, artifacts 14, catchUp 2, checkpoints 4, comments 5, context 1, delegation 16, envelopes 5, goals 14, handoff 2, inbox 16, integrations 7, invites 18, landing 22, members 15, messages 3, notifications 11, notify 4, orgs 18, plans 12, presence 1, projects 9, questions 19, reviews 14, runs 51, servers 3, thread 2, threads 64, triggers 17, turns 2, vcs 27, wake 1, watchtower 7, web 5, workflows 1, workspaces 26 | threads list refused · help only |
| agent-runtimes+models | yes · 986 | agent 31, agents 9, context 1, decide 2, models 16, plans 12, questions 19, threads 7, turns 2 | pass · — |
| inbox+notification-os | yes · 1061 | inbox 16, notifications 5, notify 3 | pass · — |
| docklayout+web-app | yes · 1059 | docklayout 8, invites 18 | pass · — |

## Dependency graph

Each row names additional plugins removed transitively. The first dependency column reads the manifest of the named plugin. The last two columns run the same closure with different starting sets. Pair rows omit both requested IDs from their losses.

| Switch | Direct requirements | Other entries lost in solo graph | Other entries lost if all enabled |
| --- | --- | --- | --- |
| activity | — | — | — |
| advisor | threads | — | — |
| agent-browser | threads | — | — |
| agent-loop | runs, threads, models | agents, cli-repl, replay, side-chat, thread-notify | agent-runtimes, agents, cli-repl, replay, side-chat, swarm, thread-notify |
| agent-mail | threads, runs | — | — |
| agent-plan | — | — | — |
| agent-presets | — | — | — |
| agent-runtimes | agent-loop, runs | — | — |
| agent-toolkit | — | — | — |
| agents | agent-loop, runs, config | — | — |
| ai-accounts | — | — | — |
| annotations | threads | — | — |
| artifacts | threads | — | spaces, tweet-context, vision |
| assist | — | — | — |
| backlog | threads, runs | — | task-collab |
| backup | — | — | — |
| best-of | threads, runs, workspace | — | — |
| branch-map | — | — | — |
| browser-use | threads | — | — |
| bubblify | threads | — | — |
| budgets | usage | — | — |
| cache | — | — | — |
| carrier-iroh | — | — | — |
| carrier-lan | — | — | — |
| catch-up | threads | — | — |
| chat-bridge | threads | — | — |
| chat-discord | — | — | — |
| chat-slack | — | — | — |
| checkpoints | runs, threads | — | — |
| cli-repl | agent-loop, threads, runs, models, tools-core | — | — |
| cloud-sessions | tools, workspace | — | — |
| code-intel | tools | — | — |
| code-viewer | — | — | — |
| codemode | models | — | — |
| comments | threads | — | — |
| compositions | — | — | — |
| compute | fleet | — | compute-hetzner, compute-local, compute-microvm, compute-ssh |
| compute-hetzner | compute | — | — |
| compute-local | compute | — | — |
| compute-microvm | compute | — | — |
| compute-ssh | compute | — | — |
| config | — | agents | agents |
| decide | models | plans | plans |
| decisions | — | — | — |
| delegation | threads, runs, triggers | workflows | workflows |
| diagrams | — | — | — |
| disk | — | — | — |
| docklayout | — | — | — |
| doctor | — | — | — |
| drafts | — | — | spaces |
| drop | members | — | — |
| dsh-compat | — | — | — |
| evals | models | — | skill-bench |
| external-hooks | — | — | — |
| fabric | web-tools, tools | — | — |
| federation | threads | — | team |
| federation-discovery | — | — | — |
| fleet | — | — | compute, compute-hetzner, compute-local, compute-microvm, compute-ssh |
| fork-sync | — | — | — |
| goals | threads, runs, triggers | — | — |
| guards | — | — | — |
| handoff | threads | — | — |
| health | — | — | — |
| host-monitor | — | — | — |
| host-open | — | — | — |
| inbox | threads, runs | — | notification-os |
| inspect | — | — | — |
| instructions | — | — | — |
| integration-queue | runs, workspace | — | — |
| invites | threads, members, web-app, web-auth, participants | — | — |
| keep-awake | — | — | — |
| launcher | — | — | — |
| leftovers | — | — | — |
| mcp | — | — | — |
| members | threads | — | drop, invites, team |
| memory | — | — | — |
| models | — | agent-loop, agents, cli-repl, decide, plans, replay, side-chat, thread-notify | agent-loop, agent-runtimes, agents, cli-repl, codemode, decide, evals, plans, replay, side-chat, skill-bench, swarm, thread-notify, thread-titles, vision |
| multiplayer | — | — | — |
| notification-os | inbox, threads, runs | — | — |
| notification-routing | threads | — | — |
| notreui | — | — | — |
| paired-servers | threads | — | — |
| pairing | — | — | relay |
| participants | — | — | invites |
| plans | threads, runs, decide | — | — |
| plugin-manager | — | — | — |
| policies | — | — | — |
| pools | — | — | — |
| portals | threads | — | — |
| pr-steward | threads, triggers | — | — |
| presence | — | — | — |
| processes | — | terminal | terminal |
| processes-supervisor | — | — | — |
| project-checks | — | — | — |
| project-scripts | — | — | — |
| projects | — | — | — |
| prompt-stash | — | — | — |
| references | — | — | — |
| relay | pairing | — | — |
| replay | threads, runs, agent-loop | — | — |
| reviews | threads, runs | — | — |
| runs | — | agent-loop, agent-mail, agents, checkpoints, cli-repl, delegation, goals, inbox, integration-queue, plans, replay, reviews, side-chat, thread-notify, triggers, watchtower, workflows | agent-loop, agent-mail, agent-runtimes, agents, backlog, best-of, checkpoints, cli-repl, delegation, goals, inbox, integration-queue, notification-os, plans, pr-steward, replay, reviews, side-chat, swarm, task-collab, thread-notify, triggers, watchtower, workflows |
| secret-sharing | — | — | — |
| secret-stores | — | — | secret-vaults |
| secret-vaults | secret-stores | — | — |
| secrets | — | — | — |
| self-improve | — | — | — |
| server-clients | — | — | — |
| sessions | — | — | — |
| share-links | threads | — | — |
| side-chat | threads, runs, agent-loop | — | — |
| skill-bench | models, evals, skills | — | — |
| skills | — | — | skill-bench |
| spaces | drafts, artifacts | — | — |
| starters | — | — | — |
| swarm | threads, runs, workspace, agent-loop, usage | — | — |
| tailscale | — | — | — |
| task-collab | threads, runs, backlog | — | — |
| team | threads, members, federation | — | — |
| terminal | processes | — | — |
| themes | — | — | — |
| thread-notify | threads, runs, agent-loop | — | — |
| thread-titles | threads, models | — | — |
| threads | — | agent-loop, agent-mail, agents, annotations, artifacts, catch-up, checkpoints, cli-repl, delegation, goals, handoff, inbox, integration-queue, notification-routing, paired-servers, plans, replay, reviews, side-chat, thread-notify, triggers, workflows, workspace | advisor, agent-browser, agent-loop, agent-mail, agent-runtimes, agents, annotations, artifacts, backlog, best-of, browser-use, bubblify, catch-up, chat-bridge, checkpoints, cli-repl, cloud-sessions, comments, delegation, drop, federation, goals, handoff, inbox, integration-queue, invites, members, notification-os, notification-routing, paired-servers, plans, portals, pr-steward, replay, reviews, share-links, side-chat, spaces, swarm, task-collab, team, thread-notify, thread-titles, triggers, tweet-context, vision, workflows, workspace |
| timestamps | — | — | — |
| toolchain | — | — | — |
| tools | — | code-intel, integration-queue, workspace | best-of, cloud-sessions, code-intel, fabric, integration-queue, swarm, workspace |
| tracing | — | — | — |
| triggers | threads, runs | delegation, goals, workflows | delegation, goals, pr-steward, workflows |
| tui-mcp | — | — | — |
| tunnel | — | — | — |
| tweet-context | artifacts | — | — |
| ui-host | — | — | — |
| ui-kit | — | — | — |
| usage | — | — | budgets, swarm |
| vision | models, artifacts | — | — |
| watchtower | runs | — | — |
| web | — | — | — |
| web-app | — | — | invites |
| web-auth | — | — | invites |
| web-tools | — | — | fabric |
| webmcp | — | — | — |
| whiteboard | — | — | — |
| workflows | threads, runs, delegation, triggers | — | — |
| workspace | threads, tools | integration-queue | best-of, cloud-sessions, integration-queue, swarm |
| workstream | — | — | workstream-github |
| workstream-github | workstream | — | — |
| threads+agent-loop | see singles | agent-mail, agents, annotations, artifacts, catch-up, checkpoints, cli-repl, delegation, goals, handoff, inbox, integration-queue, notification-routing, paired-servers, plans, replay, reviews, side-chat, thread-notify, triggers, workflows, workspace | advisor, agent-browser, agent-mail, agent-runtimes, agents, annotations, artifacts, backlog, best-of, browser-use, bubblify, catch-up, chat-bridge, checkpoints, cli-repl, cloud-sessions, comments, delegation, drop, federation, goals, handoff, inbox, integration-queue, invites, members, notification-os, notification-routing, paired-servers, plans, portals, pr-steward, replay, reviews, share-links, side-chat, spaces, swarm, task-collab, team, thread-notify, thread-titles, triggers, tweet-context, vision, workflows, workspace |
| models+inbox | see singles | agent-loop, agents, cli-repl, decide, plans, replay, side-chat, thread-notify | agent-loop, agent-runtimes, agents, cli-repl, codemode, decide, evals, notification-os, plans, replay, side-chat, skill-bench, swarm, thread-notify, thread-titles, vision |
| web-app+web-auth | see singles | — | invites |
| workspace+checkpoints | see singles | integration-queue | best-of, cloud-sessions, integration-queue, swarm |
| mcp+codemode | see singles | — | — |
| plugin-manager+config | see singles | agents | agents |
| runs+threads | see singles | agent-loop, agent-mail, agents, annotations, artifacts, catch-up, checkpoints, cli-repl, delegation, goals, handoff, inbox, integration-queue, notification-routing, paired-servers, plans, replay, reviews, side-chat, thread-notify, triggers, watchtower, workflows, workspace | advisor, agent-browser, agent-loop, agent-mail, agent-runtimes, agents, annotations, artifacts, backlog, best-of, browser-use, bubblify, catch-up, chat-bridge, checkpoints, cli-repl, cloud-sessions, comments, delegation, drop, federation, goals, handoff, inbox, integration-queue, invites, members, notification-os, notification-routing, paired-servers, plans, portals, pr-steward, replay, reviews, share-links, side-chat, spaces, swarm, task-collab, team, thread-notify, thread-titles, triggers, tweet-context, vision, watchtower, workflows, workspace |
| agent-runtimes+models | see singles | agent-loop, agents, cli-repl, decide, plans, replay, side-chat, thread-notify | agent-loop, agents, cli-repl, codemode, decide, evals, plans, replay, side-chat, skill-bench, swarm, thread-notify, thread-titles, vision |
| inbox+notification-os | see singles | — | — |
| docklayout+web-app | see singles | — | invites |
