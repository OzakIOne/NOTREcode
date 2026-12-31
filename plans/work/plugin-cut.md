---
work: plan
id: pgpartwk
workstream: rcjhw814
short: PluginCut
audience: internal
---

# Which features sit in the wrong plugin

Reviewed 2026-12-28 on `617d490c3c24`. Handed out the same day: `pgpart03` with `pgpart04`, then `pgpart01`
and `pgpart02` once the approvals work is on main. Everything else is recorded, not started.

Asked by the owner (asks `e1q9gz1r`, `dww5ztg8`): "we rly gotta we careful & avoid god plugins. lets run 5 subagents to ensure our
composition is still great on our plugins and that each feature makes sense in its current plugin otherwise we must extract it outside
in a new one".

**Result.** Most plugins are cut well. Nine features should move to a plugin of their own (or to the existing one that carries their
name), and four more once the work in progress lands. Two pieces of code exist twice, and one shared helper has the wrong owner. Large plugins that do one job stay whole.

## How it was checked

A feature moves out only if at least one of these holds. Size alone is no reason.

- **A** A person would want to switch it on or off alone.
- **B** It has its own name in a person's head, and they would not look for it where it is.
- **C** It talks to its host only through a narrow place.
- **D** Another plugin has to depend on the host just for it.

Five readers covered the 152 plugin folders in groups and read the code partly, not line by line. The lead then checked the evidence of
every "extract" and "merge" on `main`. No test ran, so every size is a count of source lines and every "what would break" is read from the
code, not tried. Line counts leave out tests and small wiring, and are approximate.

## Do first

Small, with a narrow seam, and each repairs something a person loses today without expecting it.

- [ ] **Background commands** become `background-commands`, out of `delegation` (Subagents). Size: small, about 500 lines. ^pgpart01

  Tests A, B, C. The list is about ordinary shell commands and needs no subagent (`plugins/delegation/src/background-jobs.ts:11`); it reads messages, runs and the shell through operations (`plugins/delegation/src/plugin.ts:3535`), and its card and Stop button are separate entries (`plugins/delegation/src/ui-metadata.ts:168`). Today switching Subagents off also removes the card and Stop. Would break: the operation's name in `members`, `replay`, the generated CLI and SDK lists and the shell's readers; all move in the same change.

- [ ] **Shell safeguards** become `shell-safety`, out of `workspace`. Size: small, 277 lines, plus `shell-segments.ts` (66), which both sides use and which moves to `tools-core`. ^pgpart02

  Asked for by the orchestrator: one revision changes the old and the new registration, a test proves that every guarded command is still refused with Workspace off, and a second reader tries to get a command past the guards. Tests A, C. Three guards (a type check that eats the memory, a command that reads forever, a command that writes to the installation's own data) only use the shell operations of `tools-core` (`tsc-memory-guard.ts`, `endless-read-guard.ts`, `live-store-guard.ts`, wired at `plugins/workspace/src/plugin.ts:307`). Today switching Workspace off silently drops them. Neither `guards` (conditions for "done") nor `policies` (approval rules) is the right home. The guard for the local `main` and the git guard stay in `workspace`. Would break: a gap between the old and the new registration would leave commands unguarded, so both move in one change; the `liveStores` option moves with them.

- [x] **GitHub pull requests** become `pull-requests-github`, out of `workstream-github`. Size: small to medium, about 400 lines. On main as `631bfde9cf18` (land 4833, gate green). ^pgpart03
- [x] Turn `pull-requests-github` on for the owner's installation, read it back and give the landing lead the undo line (`notre plugins disable pull-requests-github --remote`), to run before going back to a build older than `631bfde9cf18`. Done on 2026-12-30 on the server's `3af8c9db93d7` build with `notre plugins enable pull-requests-github --remote`; `plugins list` reads it back as enabled. Asked by the landing lead (2026-12-29). ^pr7gh2nb

  Tests A, B, C. Reading pull requests needs a plugin that is off by default because it writes Issues, and that requires `workstream`; the hint a person gets is to enable that plugin (`plugins/workspace/src/vcs-source.ts:766`). `pull-request-refs.ts` (326 lines) uses nothing of workstream. Would break: the hint and the default change, and an installation that enabled `workstream-github` for pull requests must keep reading them after the update without a step by hand. The new plugin stays off by default, like the old one: a member may ask for a pull request's commits, and the read uses the sign-in of the machine's owner. Do `pgpart04` first or together.

- [x] **One GitHub command runner** landed in `@notrecode/host/github-cli` at `88e5c74d48d7` (land 4784). ^pgpart04

  Verified on `ada466b556a0`. Backlog, Workstream GitHub, Pull Requests GitHub and PR Steward use `makeGithubGh`. Backlog and Workstream keep the `gh auth login` and `gh auth status` hints. PR Steward keeps its command labels and redacts credentials from errors. `packages/host/test/github-cli.test.ts` passed 6 tests and `plugins/pr-steward/test/gh-redaction.test.ts` passed 1.

## Next: larger, and the most useful

- [ ] **Projects** (list, add, picture, picker, setup) go to the existing `projects`, out of `threads`. Size: large, about 2,300 lines. ^pgpart05

  Tests B, D. Seven `projects.*` operations are declared in `plugins/threads/src/projects-contracts.ts:128`, while `projects` owns only its summary and imports its types from `threads`. `agent-loop`, `backlog`, `workspace`, `agent-runtimes`, `bubblify`, `tools-core` and `@notrecode/web-plugin` depend on `threads` for them. Would break: the project list also reads the threads table (`projects.ts:77`), the migrations are recorded under `threads`, and the two plugins could end up requiring each other. Choosing a folder must keep working with the Projects page off.

- [ ] **Clone a repository** follows to `projects`, out of `workspace`. Size: small to medium, about 740 lines. ^pgpart06

  Tests B, C. It adds a project and already uses `projects.add` and `projects.browse`. Only after `pgpart05`.

- [ ] **Files panel** becomes `files`, out of `tools-core` (Tools). Size: large but mechanical, about 5,100 lines, 4,037 of them in `ui/files.ts`. ^pgpart07

  Tests A, B, C. The panel, its commands, palette scope and path openers are separate entries beside the tool rows (`plugins/tools-core/src/plugin.ts:207`, `ui-metadata.ts:37`). The tools an agent uses to read and write files stay. Would break: links to the panel, file openers and the sandbox scenes; the panel's kind keeps its name so that saved layouts still open.

- [ ] **Update NOTREcode** becomes `installation-updates`, out of `plugin-manager`. Size: large, about 3,000 lines. ^pgpart08

  Tests A, B, C. It has its own settings block (`plugins/plugin-manager/src/builtin.ts:18`), seven `installation.*` operations, a panel and a chip, and takes only the store and contracts from its host. Would break: `plugin-manager` cannot be switched off, while the new plugin could; `installation.version` has to keep answering, because serve, backup and doctor ask it.

- [ ] **Coding CLIs** (install, versions, updates) become `harnesses`, out of `ai-accounts`. Size: large, about 5,000 lines. ^pgpart09

  Tests B, C, D. Sixteen `harness.*` operations and an own Settings section (`plugins/ai-accounts/src/ui-metadata.ts:84`); doctor, cloud sessions and plugin installation call them without wanting accounts. The existing audit already names it. Would break: sign-in needs the installed CLI, and the stored versions and grants have their own migrations.

- [ ] **Video and animation tools** become `animations`, out of `tweet-context`. Size: medium, about 1,350 lines. ^pgpart10

  Tests A, B. Two of its three operations are `animations.*`, with their own video settings. Nobody who wants to rebuild an animation from a video looks under tweets. Would break: both use one ffmpeg runner and one image store, so those need a shared home first.

## One job done twice

- [ ] **"Saving to" control**: `plugins/config/src/ui/save-target.ts` and `plugins/plugin-manager/src/ui/save-target.ts` are the same file but for three lines. Size: small, removes about 140 lines. ^pgpart11

  One shared component.

- [ ] **Image viewer**: `plugins/threads/src/ui/image-gallery-component.ts` with `image-zoom.ts`, and `plugins/plugin-manager/src/ui/discover/shot-gallery.ts:85`. Size: small to medium. ^pgpart12

  One shared component in `@notrecode/web-plugin`, not a plugin. Would break: keys and zoom may differ between the two; the viewer in threads is the fuller one.

## After the work in progress lands

These parts are being changed now. The seam is checked, the cut waits.

- [ ] **Questions and visual reviews** become `questions`, out of `agent-loop`. Size: large, about 12,000 lines with the card and the reviews. ^pgpart13

  Tests A, B, D. Nineteen `questions.*` operations, an own switch (`plugins/agent-loop/src/plugin.ts:113`), an own migration and two panels; seven other plugins import them. The most useful large cut. Waits for the question card and the answer cards. Would break: an agent's turn pauses on a question, so that pause becomes the contract between the two.

- [ ] **Approval envelopes** get their own entry, out of `reviews`. Size: small. ^pgpart14

  Tests C, D. They already are a separate plugin at run time that five others use; only the entry and folder are shared. Waits for approvals. Would break: the id is in the list of plugins that may issue approvals, so it must not change.

- [ ] **Rights and changes** move out of `runs`, next to the approvals. Size: small, about 550 lines. ^pgpart15

  Tests B, D. Waits for approvals.

- [ ] **`change-asks.ts`** moves out of `threads` to the owner of approvals. Size: small, 67 lines. ^pgpart16

  Test D: only `agent-loop` and `agent-runtimes` use it. Waits for approvals.

## Later: true, but little use now

Not accepted as work. Each needs a reason beyond tidiness to start.

| Feature                                    | Today              | Could be                 | Why later                                                                                       |
| ------------------------------------------ | ------------------ | ------------------------ | ----------------------------------------------------------------------------------------------- |
| Pull request pages                         | `workspace`        | `pull-requests`          | About 4,000 lines; decide after `pgpart03` shows how the provider behaves alone                  |
| Email, web push                            | `inbox`            | their own entries        | Already separate plugins at run time; configuring them is the switch, and the settings would move |
| First run and setup                        | `plugin-manager`   | `onboarding`             | Always needed, so no switch to gain; already in the existing audit                             |
| Sharing setup                              | `plugin-manager`   | `sharing-setup`          | Has to be there before any team plugin is on                                                    |
| Presets and Zen mode                       | `plugin-manager`   | `presets`                | Already in the existing audit                                                                   |
| Running elsewhere                          | `runs`             | `running-elsewhere`      | About 1,100 lines, also feeds `notre status`                                                    |
| GitHub pull request events                 | `triggers`         | with `pgpart03`           | `pr-steward` depends on it; other plugins already bring their own trigger sources               |
| Setting up accounts on another machine     | `ai-accounts`      | `account-provisioning`   | About 2,100 lines, little used now; already in the existing audit                               |
| Side chat in the shell                     | `apps/web`         | the side chat's plugin   | A real special case in the shell (golden rule 16), but spread over its state and view           |
| Discord and Slack settings                 | `chat-bridge`      | `chat-discord`, `chat-slack` | The adapters are already apart; only settings and sign-in are left                          |
| Tracker sync                               | `backlog`          | one plugin per tracker   | Already in the existing audit                                                                   |
| Create, test and publish a plugin          | `plugin-manager`   | `plugin-authoring`       | Small, and people do look for it there                                                          |
| Generated-title button                     | `threads`          | `thread-titles`          | 98 lines, hides itself already                                                                  |
| `runs retry` and `runs resume`             | `agent-loop`       | `runs`                   | They share code with the chat command; only a file would move                                   |

## Dropped after the check

- Replay inside `threads`: about 150 uses in the thread view, so no narrow seam.
- Queue controls and the turn rail in `threads`: part of reading a thread. A setting is enough if someone wants them off.
- "Turn on Fleet" in `config`: it is there because Fleet is off at that moment and cannot show anything itself.
- `/model` and `/agent` in the terminal UI and the REPL: two small tables for two surfaces, already kept in step.
- Remembered thread pages in `members`: they follow its access rules.

## Fine as it is

- **Large with one job**: the rest of `threads` (search, board, mentions, quotes, attachments, drafts, archive, unread), `agent-runtimes`, `integration-queue`, `triggers`, `federation`, `web-auth`, `usage`, and the core of `runs`, `delegation`, `agent-loop` and `workspace`. `fleet` is judged again after its redesign.
- **Close but different jobs, not merged**: `workstream`, `backlog`, `plans`, `goals`, `agent-plan`, `task-collab` and `decisions`; `reviews`, `comments` and `annotations`; `guards` and `policies`.
- **Small plugins**: no needless split found among them.
- The draft question ([draft names](draft-names.md)) and what still works with a plugin off ([composition audit](composition-audit-disable.md)) have their own plans.

## Against the existing audit

`tooling/composition/god-plugins.allow.json` already holds a verdict for 99 large plugins, 11 of them "split". It asks whether a part could
be swapped for another implementation. This review asks what a person would look for or switch off, so the two differ in places.

- **Agree**: `ai-accounts`, `agent-loop`, `plugin-manager`, `workspace`, `inbox`, `backlog`.
- **Differ**: the audit says "keep" for `threads`, `tools-core`, `delegation`, `reviews` and `tweet-context`. For the first three its reason does not mention Projects, the Files panel or background commands. For `tweet-context` it keeps both halves because they share the ffmpeg runner; that is a cost of the move, not a reason for a person to look there.
- **Not proposed here**: its splits for `relay`, `federation`, `mcp`, `workstream` and the journal of `runs`. They are about swappable parts and stay valid.

Whoever lands an item updates that row in the same change.

## One automatic check

- [ ] **A large plugin may not take in a new feature family unnoticed.** Extend the `god-plugins` tree rule. ^pgpart17

  Today it fails for a large plugin with no row, but not when a plugin that has a row keeps growing. Each row gets an `owns` list: the first part of its operation names (`questions`, `projects`) and the ids of its panels, settings sections, status items and context cards. A declared name that is not listed fails with: "`<plugin>` now owns `<name>`. Is it this plugin's job? Add it to `owns` with the reason, or give it its own plugin."

**Exact**: it compares names written in the code with a list, without a score or a guess. **Cheap**: the rule already reads these files and
operation names, so it adds no run; the cost was not measured. **Noise**: a rough text search finds about 330 such names in all plugins. In the last
seven days about 15 to 20 names appeared in plugins that already existed, among them the setup for sharing, Zen mode, rights and visual
reviews, which are the cases this review had to find by hand. The first `owns` lists are generated from today's code.

**What it does not see**: a feature that adds no name of its own (the shell safeguards), code outside the plugins (the side chat in the shell),
and growth inside a family that is already listed. It asks the question; a person or a reviewer still answers it.
