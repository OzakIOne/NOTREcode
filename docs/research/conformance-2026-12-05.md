# Conformance: VISION, PRINCIPLES, golden rules and DECIDED rows against the code (2026-12-05)

Read on `main@origin` `xooxzqpx` (after the plans/work cleanup). Every VISION.md line marked ✓ or ◐, every
PRINCIPLES.md rule, every AGENTS.md golden rule (1–19) and every `DECIDED` row left in `plans/work/*.md` (except
`web-thread-ux.md`, which the web lead owns) was checked for evidence in code, tests or a gate.

Verdicts: **CONFORMS** (evidence found, cited as file:line or a test name), **DRIFT** (the claim and the code disagree:
either side may be wrong), **MISSING** (decided or claimed, not built), **UNVERIFIED** (no evidence located in this
pass; per PRINCIPLES Engineering 12 this is unknown, not absent).

Method. Mechanical first: `node --run obvious:check`, `node --run features:check`,
`node verification/src/features/main.ts report --vision`, the plugin-off matrix
(`verification/src/plugin-off/matrix.ts`), a scan for `node:*` imports and `effect/unstable`, and a token check of every
backticked name in a ✓/◐ line against the source tree. Then each VISION line was matched against the 94 plugin feature
lists (`plugins/*/features.json`, TF-IDF over title, summary and operations); a match scoring ≥ 0.3 cites the feature
and its first proof. Hand probes override the match for the lines named in the tables. A ✓ line with no match and no
probe is UNVERIFIED, not CONFORMS.

## Counts

| Source                       | Checked | CONFORMS | DRIFT | MISSING | UNVERIFIED |
| ---------------------------- | ------- | -------- | ----- | ------- | ---------- |
| VISION ✓ lines               | 239     | 87       | 7     | 0       | 145        |
| VISION ◐ lines               | 109     | 108      | 1     | 0       | 0          |
| VISION ○ lines (understated) | 16      | —        | 16    | —       | —          |
| PRINCIPLES.md rules          | 56      | 35       | 7     | 1       | 13         |
| AGENTS.md golden rules       | 19      | 9        | 5     | 1       | 4          |
| `DECIDED` rows (plans/work)  | 76      | 52       | 0     | 15      | 9          |

The ◐ rows count as CONFORMS when the line's own `missing:` clause names the gap; they were not re-proven. The 16 ○
rows were not in scope but turned up as built: listed so the VISION owner can move them.

## Mismatches, ranked

Which side should change, and why. **V** = VISION or a plan should change, **C** = the code should change.

| #   | Where                            | Mismatch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Side                    | Why                                                                                                                                                                                              | Done here                         |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| 1   | VISION 13.7 ✓                    | “Code mode runs in a sandbox with no network”: Node 24's permission model has no network switch; the default relies on a vm context with deleted globals, which Node documents as no security boundary (`plugins/codemode/README.md:95`). The OS wrapper is opt-in                                                                                                                                                                                                                                                                       | V now, C next           | The security floor claims more than it enforces. Isolated plugins already fail closed (`packages/plugin-host/src/isolation/isolated-plugin.ts:107`); code mode should reuse that `NetworkDenial` | VISION → ◐                        |
| 2   | VISION 16.2 ✓ / golden rule 9    | “Every user-visible feature ships with tests and recorded proof”: `features:check` prints 356 “surface evidence is missing” warnings                                                                                                                                                                                                                                                                                                                                                                                                     | V now, C over time      | The gate warns instead of failing, so the ✓ is aspirational                                                                                                                                      | VISION → ◐                        |
| 3   | golden rule 11, VISION 2.1       | `node --run obvious:check` was red on main: 9 settings read as the `<plugin> <field>.` placeholder (evals ×3, agents ×2, processes-supervisor ×2, cache ×2)                                                                                                                                                                                                                                                                                                                                                                              | C                       | Two causes: undescribed fields, and the registry ignored a description nested under `allOf` for a refined Schema                                                                                 | fixed (2 revisions)               |
| 4   | VISION 8.7 ✓                     | `features report --vision`: “8.7 ✗ ✓ line owes proof — plans/steps-with-conditions” (no CLI recording)                                                                                                                                                                                                                                                                                                                                                                                                                                   | V (or record it)        | The feature list itself says the proof is missing                                                                                                                                                | VISION → ◐                        |
| 5   | VISION 2.18 ✓ vs 2.10 ✗          | “A setting marked deprecated says so with its removal date”: no removal date exists; 2.10 records the owner removed deprecation; the mechanism (`maocode/deprecated`, `SettingDeprecation`, the diff's stale list, the web form's text) is used only by a test fixture                                                                                                                                                                                                                                                                   | C (delete)              | Pre-release rule: dead code is deleted, and the owner already rejected deprecation windows                                                                                                       | VISION → ◐; deletion listed below |
| 6   | golden rule 1, VISION 1.31 ○     | Any plugin off: `knownBroken['all-off'] = ['recover']` (`verification/src/plugin-off/matrix.ts:79`); slices S3–S6 of `plans/work/any-plugin-off.md` open, S3 `DECIDED` and unbuilt. VISION 1.31 says no combination test exists, yet `optional-off` and `all-off` rows run                                                                                                                                                                                                                                                               | C (S3) and V (1.31 → ◐) | The rule holds for single plugins, not for combinations                                                                                                                                          | listed                            |
| 7   | golden rule 15, plugin-ui-kit S9 | Two “ago” formatters: `TextKit.age` (`packages/runtime-contracts/src/text.ts:17`) and `Stamp.relative` (`plugins/timestamps/src/clock.ts:21`, “Yesterday”, locale dates). S9 `DECIDED` one helper app-wide (`@maocode/web-plugin/relative-time`), never built                                                                                                                                                                                                                                                                            | C                       | One concern, one system; the two disagree on “now” vs “just now” and on dates                                                                                                                    | listed                            |
| 8   | 16 VISION ○ lines                | Built but still ○ “missing: all of it”: 3.17 best-of, 6.25 team join requests (`members.request`, `plugins/team/src/requests.ts`), 6.26 ask-to-steer (`plugins/team/src/steer.ts`), 7.18 `runs.elsewhere` (`apps/cli/src/commands/status.ts:353`), 10.24 shortcut sheet, 10.82 stacked sidebar groups, 10.88 every-panel test, 10.89 rail counts, 10.91 annotations, 10.97 tweet-context, 10.103 dock-fit test, 10.107 terminal, 10.110 catch-up, 10.112 inspect, 10.113 price-tag, 1.31 plugin-off matrix, 4.12 whiteboard/deliverables | V                       | VISION understates the product; the web lead owns §10 (left for them)                                                                                                                            | listed only                       |
| 9   | VISION 5.14–5.18, 6.17           | Stale text: 5.14's missing: lists files-viewed (built, `reviews.markViewed`); 5.15–5.18 have no status glyph; 6.17's missing: says the roster keys one installation and one repository, but `repos: RepoKey[]` exists                                                                                                                                                                                                                                                                                                                    | V                       | Text drift only                                                                                                                                                                                  | listed                            |
| 10  | feature citations                | `features report --vision` cites lines that moved: `web-auth/session-extend` cites 10.44 (now the phone landing line, session lifetime is 10.49), `agent-browser/browser-panel` cites 16.12                                                                                                                                                                                                                                                                                                                                              | C (features.json)       | Citations are by number; numbers moved when lines were inserted                                                                                                                                  | listed                            |
| 11  | account-budgets                  | `quotaShare` and `windows: N` rules `DECIDED`, “not built” (`plans/work/account-budgets.md:26-27`)                                                                                                                                                                                                                                                                                                                                                                                                                                       | C                       | Decided by the owner                                                                                                                                                                             | listed                            |
| 12  | multiplayer D4–D6                | `comments` plugin with an audience, the `comment` right and commenter role, “Already approved by …” on an approval race: no code (`DECIDED` 2026-12-05)                                                                                                                                                                                                                                                                                                                                                                                  | C                       | Decided today; expected to be missing                                                                                                                                                            | listed                            |
| 13  | r19 rows 3–4                     | “Open in editor” and a land button in the header actions; a pre-started codemode sandbox setting: no code                                                                                                                                                                                                                                                                                                                                                                                                                                | C                       | Decided, not built                                                                                                                                                                               | listed                            |
| 14  | team-space TV12                  | Team switcher in the web Team panel and TUI `/team`: no code (VISION 6.27 ◐ says so)                                                                                                                                                                                                                                                                                                                                                                                                                                                     | C                       | Consistent with VISION; still unbuilt                                                                                                                                                            | listed                            |

## Fixed in this batch

1. `fix(config): read a refined setting's description from its allOf check` — `plugins/config/src/registry.ts`
   `describedBy`; failing first: `plugins/config/test/registry-description.test.ts` (expected the annotation, got
   `fixture-described token.`), green after.
2. `fix(settings): describe the evals, agents and processes options` — failing first:
   `tooling/obvious/test/settings.test.ts` listed 7 keys, green after; the processes notes moved from the registry's side
   table into the Schema so `processes` and `processes-supervisor` read one source.
3. `docs(vision): mark four ✓ lines partial where the code does not hold them` — 2.18, 8.7, 13.7, 16.2 → ◐ with a
   `missing:` clause.

## Larger gaps, ranked (not built here)

1. **Code mode fails closed on the network** (security floor, VISION 13.7). Reuse the isolation's `NetworkDenial`
   wrapper (`sandbox-exec` / `unshare -rn`) by default for `code.run`; refuse with the same recovery hint when no wrapper
   exists, unless `codemode.allowUnenforcedNetwork`. M; needs the owner's OK because hosts without a sandbox lose code mode.
2. **any-plugin-off S3–S6** (golden rule 1): core keeps a minimal `plugins.enable/disable/list`; then docklayout-off
   hint, follow-ups on web/TUI, live-disable rows. S + S + M + M.
3. **Proof debt: 356 surface warnings** (golden rule 9): make `features:check` count missing surface evidence against a
   per-plugin ceiling that only goes down, like the knip and lint caps. M for the ratchet; the debt itself is large.
4. **Delete the settings deprecation mechanism** (pre-release rule, VISION 2.10/2.18): `SettingDeprecation`,
   `deprecatedSetting`, `withDeprecation`, the config diff's stale list, `apps/cli/test/config-deprecation.test.ts`, the
   web form's deprecation text. S–M, ~10 files.
5. **One relative-time helper** (golden rule 15, S9): `Stamp.relative` reads through `TextKit.age` or the reverse, one
   vocabulary for “now”/“just now”/“Yesterday”. S, visible text changes.
6. **account-budgets `quotaShare` and `windows: N`**. M.
7. **multiplayer D4–D6** (comments plugin with audience, comment right, approval-race message). M–L.
8. **r19 header items** (Open in editor, land button) and the pre-started codemode sandbox behind a bench. S + M.
9. **Second pass over the 145 UNVERIFIED ✓ lines**, one VISION section per pass, each line given a file:line or moved to
   ◐/UNVERIFIED in plans/17. M.
10. **Feature citations by stable id** instead of `section.number`, so inserting a VISION line cannot misattribute proof.
    S.

## VISION.md

✓ and ◐ lines. Evidence “feature `p/id` → file” is the plugin feature list entry that matched the line and its first
proof; a hand probe names file:line.

#### §1

| Line | Status | Verdict                       | Evidence                                                                                                  |
| ---- | ------ | ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1.1  | ✓      | CONFORMS                      | `packages/kernel/src/operation.ts:44` (`defineOperation`)                                                 |
| 1.2  | ✓      | CONFORMS                      | `packages/kernel/src/plan.ts:154` (`ImplConflict`)                                                        |
| 1.3  | ✓      | CONFORMS                      | `plugins/config/src/resolve.ts:21` (installation → profile → project → thread)                            |
| 1.4  | ✓      | CONFORMS                      | `packages/kernel/test/operations.test.ts:34` “an operation nobody extends compiles to its implementation” |
| 1.5  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                          |
| 1.6  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                          |
| 1.7  | ✓      | CONFORMS                      | `packages/conformance/src/runtime-checks.ts:80` (hot-reload check)                                        |
| 1.8  | ✓      | CONFORMS                      | `packages/plugin-host/test/revert.test.ts` (restore after restart)                                        |
| 1.9  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.10 | ✓      | CONFORMS                      | `plugins/plugin-manager/test/manager.test.ts`                                                             |
| 1.11 | ✓      | CONFORMS                      | `plugins/plugin-manager/test/manager.test.ts` (“installs a local directory: lockfile…”)                   |
| 1.12 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                          |
| 1.13 | ✓      | CONFORMS                      | `plugins/plugin-manager/src/claude-code.ts:11`, `plugins/plugin-manager/test/packs.test.ts`               |
| 1.14 | ✓      | CONFORMS                      | `plugins/plugin-manager/test/create.system.test.ts`                                                       |
| 1.15 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                          |
| 1.16 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.17 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.18 | ✓      | CONFORMS                      | `packages/language-host/src/wasm.ts`                                                                      |
| 1.19 | ✓      | CONFORMS                      | `packages/language-host/src/lua.ts`                                                                       |
| 1.20 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.22 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.25 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                          |
| 1.26 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.27 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.28 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                         |
| 1.29 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                          |

#### §2

| Line | Status | Verdict                       | Evidence                                                                                                                                                                                                                                       |
| ---- | ------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1  | ✓      | DRIFT → fixed                 | on main 9 settings showed the `<plugin> <field>.` placeholder (`tooling/obvious/test/settings.test.ts:35` red); fixed in this batch                                                                                                            |
| 2.2  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.3  | ✓      | CONFORMS                      | `plugins/config/src/contracts.ts:295` (`config.export`)                                                                                                                                                                                        |
| 2.4  | ✓      | CONFORMS                      | `apps/cli/src/cli.ts:128` (`ops.explain`)                                                                                                                                                                                                      |
| 2.5  | ✓      | CONFORMS                      | `plugins/compositions/src/plugin.ts:537` (approve to apply)                                                                                                                                                                                    |
| 2.6  | ✓      | CONFORMS                      | `plugins/external-hooks/src/hooks.ts:48`                                                                                                                                                                                                       |
| 2.7  | ✓      | CONFORMS                      | `apps/cli/src/commands/setup.ts:1` (onboarding steps)                                                                                                                                                                                          |
| 2.8  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.9  | ✓      | CONFORMS                      | `apps/cli/src/cli.ts:137` (`ops.list`)                                                                                                                                                                                                         |
| 2.11 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                                                                                                                              |
| 2.12 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                                                                                                                              |
| 2.13 | ✓      | CONFORMS                      | feature `starters/starter-tasks` → `apps/web/test/starter-tasks.system.test.ts`                                                                                                                                                                |
| 2.14 | ✓      | CONFORMS                      | feature `starters/starter-tasks` → `apps/web/test/starter-tasks.system.test.ts`                                                                                                                                                                |
| 2.15 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.17 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.18 | ✓      | DRIFT                         | `SettingDeprecation` has `since`/`replacement`/`reason` and no removal date (`packages/runtime-contracts/src/settings.ts:146`); 2.10 says the owner removed deprecation; only a test fixture uses it (`plugins/config/test/config.test.ts:31`) |
| 2.19 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.20 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.21 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.22 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                               |
| 2.23 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                                                                                                                              |

#### §3

| Line | Status | Verdict                       | Evidence                                                                                     |
| ---- | ------ | ----------------------------- | -------------------------------------------------------------------------------------------- |
| 3.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.2  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                            |
| 3.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.4  | ✓      | CONFORMS                      | `plugins/delegation/src/contracts.ts:43` (`agent.delegate`)                                  |
| 3.5  | ✓      | CONFORMS                      | `plugins/goals/src/rules.ts:43` (stalled rounds)                                             |
| 3.6  | ✓      | CONFORMS                      | `plugins/agent-loop/src/turn.ts:217`                                                         |
| 3.7  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.8  | ✓      | CONFORMS                      | `plugins/instructions/src/plugin.ts:12`                                                      |
| 3.9  | ✓      | CONFORMS                      | `plugins/agent-loop/src/settings.ts:104` (`editFormats` by model)                            |
| 3.10 | ✓      | CONFORMS                      | feature `codemode/typed-api` → `plugins/codemode/test/declarations.test.ts`                  |
| 3.11 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.12 | ✓      | CONFORMS                      | feature `agent-loop/ask-the-user` → `plugins/agent-loop/test/questions.test.ts`              |
| 3.13 | ✓      | CONFORMS                      | `plugins/reviews/src/contracts.ts:78` (exact quotes)                                         |
| 3.14 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                            |
| 3.15 | ✓      | CONFORMS                      | `plugins/checkpoints/src/store.ts:150`                                                       |
| 3.16 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.19 | ◐      | CONFORMS (partial, as stated) | feature `advisor/second-opinion` → `plugins/advisor/test/advisor.test.ts`                    |
| 3.20 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.21 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.22 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                            |
| 3.23 | ✓      | CONFORMS                      | feature `project-checks/results-card` → `plugins/project-checks/test/project-checks.test.ts` |
| 3.24 | ✓      | CONFORMS                      | feature `side-chat/side-chat` → `plugins/side-chat/test/side-chat.test.ts`                   |
| 3.25 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.26 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.27 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.28 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |
| 3.29 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                             |

#### §4

| Line | Status | Verdict                       | Evidence                                                                                                                                                                            |
| ---- | ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.1  | ✓      | CONFORMS                      | `plugins/tools-core/src/contracts.ts:316` (`shell.run`)                                                                                                                             |
| 4.2  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                    |
| 4.3  | ✓      | CONFORMS                      | `plugins/code-intel/src/format.ts:244`, `plugins/code-intel/test/format.test.ts`                                                                                                    |
| 4.4  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                    |
| 4.5  | ✓      | CONFORMS                      | `plugins/web-tools/src/pinned-lookup.ts:8`, `plugins/artifacts/test/pinned-dial.test.ts`                                                                                            |
| 4.6  | ✓      | CONFORMS                      | feature `mcp/exposed-tools` → `plugins/mcp/test/server.test.ts`                                                                                                                     |
| 4.7  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                    |
| 4.8  | ✓      | CONFORMS                      | feature `skills/on-demand` → `plugins/skills/test/skills.test.ts`                                                                                                                   |
| 4.9  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                    |
| 4.11 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                    |
| 4.12 | ◐      | DRIFT (understated)           | whiteboard plugin (`plugins/whiteboard/features.json`, 4 features) and a deliverables view (`plugins/artifacts/src/ui/deliverables.ts`) exist; the missing: clause still lists both |
| 4.13 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                    |
| 4.14 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                    |
| 4.15 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                                                                   |

#### §5

| Line | Status | Verdict                       | Evidence                                                                                                                                                 |
| ---- | ------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                         |
| 5.2  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                         |
| 5.4  | ✓      | CONFORMS                      | feature `workspace-jj/workspace` → `plugins/workspace-jj/test/workspaces.test.ts`                                                                        |
| 5.5  | ✓      | CONFORMS                      | feature `workspace-jj/recipe` → `plugins/workspace-jj/test/recipe-trust.test.ts`                                                                         |
| 5.6  | ✓      | CONFORMS                      | feature `integration-queue/batch-bisect` → `plugins/integration-queue/test/batch.system.test.ts`                                                         |
| 5.7  | ✓      | CONFORMS                      | `plugins/workspace-jj/src/git.ts:358` (`worktree add`)                                                                                                   |
| 5.8  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                         |
| 5.10 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                         |
| 5.11 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                                        |
| 5.13 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                         |
| 5.14 | ✓      | DRIFT (text)                  | missing: still lists “marking files as viewed”, built (`reviews.markViewed`, docs/research/dsh-gap-2026-12-04.md row 2); 5.15–5.18 carry no status glyph |
| 5.19 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                         |
| 5.21 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                         |
| 5.22 | ✓      | CONFORMS                      | feature `workspace-jj/multi-repo` → `plugins/workspace-jj/test/project.test.ts`                                                                          |
| 5.23 | ✓      | CONFORMS                      | feature `checkpoints/diff` → `plugins/checkpoints/test/checkpoints.system.test.ts`                                                                       |
| 5.24 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                                        |
| 5.27 | ◐      | CONFORMS (partial, as stated) | feature `thread-notify/creator-turn-notices` → `plugins/thread-notify/test/notify.test.ts`                                                               |

#### §6

| Line | Status | Verdict                       | Evidence                                                                                                                                 |
| ---- | ------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 6.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.2  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.4  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.5  | ◐      | CONFORMS (partial, as stated) | feature `notification-os/os-approve` → `plugins/notification-os/test/notify-send.system.test.ts`                                         |
| 6.6  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.7  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.8  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                        |
| 6.9  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.10 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                        |
| 6.12 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                        |
| 6.13 | ✓      | CONFORMS                      | feature `inbox/desktop-notifications` → plugins/inbox/test/desktop-notifications.system.test.ts                                          |
| 6.14 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.15 | ✓      | CONFORMS                      | feature `server-clients/live` → `plugins/server-clients/test/server-clients.test.ts`                                                     |
| 6.16 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.17 | ✓      | DRIFT (text)                  | missing: says the roster keys a member by one installation and one repository; `RepoKey`/`repos` exist (`plugins/team/src/contracts.ts`) |
| 6.18 | ✓      | CONFORMS                      | feature `team/trailers` → `plugins/team/test/resolve.test.ts`                                                                            |
| 6.20 | ◐      | CONFORMS (partial, as stated) | feature `web-auth/ask-access` → `packages/runtime/test/web-serve.test.ts`                                                                |
| 6.21 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                        |
| 6.22 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                         |
| 6.23 | ✓      | CONFORMS                      | feature `inbox/notification-actions` → `plugins/inbox/test/actions.test.ts`                                                              |
| 6.27 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                        |

#### §7

| Line  | Status | Verdict                       | Evidence                                                                              |
| ----- | ------ | ----------------------------- | ------------------------------------------------------------------------------------- |
| 7.1   | ✓      | CONFORMS                      | `plugins/runs/test/crash.system.test.ts:109` (kill -9 between side effect and commit) |
| 7.2   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.3   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.4   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.5   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.6   | ✓      | CONFORMS                      | feature `triggers/sources` → `plugins/triggers/test/triggers.test.ts`                 |
| 7.7   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.8   | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                     |
| 7.9   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.10  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.11  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.11a | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                     |
| 7.12  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                     |
| 7.13  | ◐      | CONFORMS (partial, as stated) | feature `runs/simulate-a-workflow` → `plugins/runs/test/simulate.test.ts`             |
| 7.15  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.16  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |
| 7.17  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                      |

#### §8

| Line | Status | Verdict                       | Evidence                                                                                                                                  |
| ---- | ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 8.1  | ✓      | CONFORMS                      | feature `backlog/board` → `plugins/backlog/test/board-ui.effect.test.ts`                                                                  |
| 8.2  | ✓      | CONFORMS                      | `plugins/backlog/src/service.ts:568` (Linear)                                                                                             |
| 8.4  | ✓      | CONFORMS                      | feature `backlog/dependencies` → `plugins/backlog/test/board.test.ts`                                                                     |
| 8.5  | ✓      | CONFORMS                      | feature `backlog/tracker-auto-start` → `plugins/backlog/test/auto-start.test.ts`                                                          |
| 8.6  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                         |
| 8.7  | ✓      | DRIFT                         | `node verification/src/features/main.ts report --vision`: “8.7 ✗ ✓ line owes proof — plans/steps-with-conditions” (CLI recording missing) |
| 8.8  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                          |

#### §9

| Line | Status | Verdict                       | Evidence                                                  |
| ---- | ------ | ----------------------------- | --------------------------------------------------------- |
| 9.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                          |
| 9.2  | ✓      | UNVERIFIED                    | no evidence located in this pass                          |
| 9.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                          |
| 9.4  | ✓      | UNVERIFIED                    | no evidence located in this pass                          |
| 9.5  | ✓      | CONFORMS                      | `plugins/ai-accounts/src/store.ts:31` (`exhausted_until`) |
| 9.6  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here         |
| 9.7  | ✓      | UNVERIFIED                    | no evidence located in this pass                          |
| 9.8  | ✓      | UNVERIFIED                    | no evidence located in this pass                          |
| 9.13 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here         |
| 9.14 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here         |
| 9.15 | ✓      | UNVERIFIED                    | no evidence located in this pass                          |

#### §10

| Line   | Status | Verdict                       | Evidence                                                                                |
| ------ | ------ | ----------------------------- | --------------------------------------------------------------------------------------- |
| 10.1   | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.2   | ✓      | CONFORMS                      | feature `policies/every-channel` → `plugins/policies/test/policies.test.ts`             |
| 10.3   | ✓      | CONFORMS                      | `apps/cli/src/errors.ts` hints; `apps/cli/test/obvious.test.ts`                         |
| 10.4   | ✓      | CONFORMS                      | `apps/cli/src/lkg/install-kind.ts`, `apps/cli/test/upgrade.test.ts`                     |
| 10.5   | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.6   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.7   | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.8   | ✓      | CONFORMS                      | feature `relay/relay-tunnel` → `plugins/relay/test/relay.system.test.ts`                |
| 10.9   | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.10  | ✓      | CONFORMS                      | `packages/sdk/test/codegen.test.ts`                                                     |
| 10.11  | ✓      | CONFORMS                      | `plugins/mcp/src/surface.ts:17` (`tools.search`/`describe`/`call`)                      |
| 10.12  | ✓      | CONFORMS                      | `apps/cli/test/acp.system.test.ts`                                                      |
| 10.13  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.14  | ✓      | CONFORMS                      | feature `webmcp/page-tools` → `plugins/webmcp/test/webmcp.test.ts`                      |
| 10.15  | ✓      | CONFORMS                      | feature `themes/dshfiles-themes` → `plugins/themes/test/catalog.test.ts`                |
| 10.16  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.17  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.18  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.20  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.21  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.22  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.23  | ✓      | CONFORMS                      | `packages/docklayout/src/ui/update.ts:233` (zen)                                        |
| 10.27  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.28  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.29  | ✓      | CONFORMS                      | `node --run obvious:check` → 4 files, 18 tests passed (after the fix)                   |
| 10.30  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.31  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.32  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.33  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.34  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.35  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.36  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.37  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.38  | ✓      | CONFORMS                      | feature `tui/actions` → `apps/tui/test/actions.test.ts`                                 |
| 10.39  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.40  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.41  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.42  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.43  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.44  | ◐      | CONFORMS (partial, as stated) | feature `web-auth/session-extend` → `plugins/web-auth/test/sessions.test.ts`            |
| 10.45  | ✓      | CONFORMS                      | feature `goals/pause-and-resume` → `plugins/goals/test/goals.test.ts`                   |
| 10.46  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.47  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.48  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.49  | ◐      | CONFORMS (partial, as stated) | feature `web-auth/session-extend` → `plugins/web-auth/test/sessions.test.ts`            |
| 10.50  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.51  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.52  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.53  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.54  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.55  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.59  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.60  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.61  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.62  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.63  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.64  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.65  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.66  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.67  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.68  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.69  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.70  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.71  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.72  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.73  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.74  | ◐      | CONFORMS (partial, as stated) | feature `workspace-jj/history` → `apps/web/test/vcs-follow.system.test.ts`              |
| 10.75  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.76  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.77  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.78  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                       |
| 10.80  | ✓      | CONFORMS                      | feature `processes/stack-rows` → `plugins/processes/test/process-rows.effect.test.ts`   |
| 10.85  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                        |
| 10.86  | ◐      | CONFORMS (partial, as stated) | feature `launcher/new-tab-launcher` → `plugins/launcher/test/launcher.effect.test.ts`   |
| 10.87  | ✓      | CONFORMS                      | feature `ai-accounts/thread-routes` → `plugins/observability/test/usage-thread.test.ts` |
| 10.94  | ◐      | CONFORMS (partial, as stated) | feature `launcher/rail-folders` → `packages/docklayout/test/rail.test.ts`               |
| 10.104 | ✓      | CONFORMS                      | `apps/web/test/inputs-keep-focus.system.test.ts`                                        |
| 10.105 | ✓      | CONFORMS                      | feature `workspace-jj/multi-repo` → `plugins/workspace-jj/test/project.test.ts`         |
| 10.106 | ✓      | CONFORMS                      | `plugins/webmcp/src/pages.ts:20` (“no countdown”)                                       |

#### §11

| Line  | Status | Verdict                       | Evidence                                                                                        |
| ----- | ------ | ----------------------------- | ----------------------------------------------------------------------------------------------- |
| 11.1  | ✓      | CONFORMS                      | `plugins/federation/src/peer-client.ts:32` (did:key)                                            |
| 11.2  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.4  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.5  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.6  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.7  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.8  | ◐      | CONFORMS (partial, as stated) | feature `carrier-lan/code-pairing-over-lan` → `plugins/carrier-lan/test/lan-pair.test.ts`       |
| 11.10 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.12 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.13 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.14 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.15 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.16 | ✓      | CONFORMS                      | feature `fleet/sharding-and-recovery` → `plugins/fleet/test/fleet.test.ts`                      |
| 11.17 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.18 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.19 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.20 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.21 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.22 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                |
| 11.24 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.25 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.26 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.27 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.28 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.31 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.32 | ◐      | CONFORMS (partial, as stated) | feature `ai-accounts/harness-update` → `plugins/ai-accounts/test/harness-update.system.test.ts` |
| 11.33 | ✓      | CONFORMS                      | feature `keep-awake/keep-awake` → `plugins/keep-awake/test/keep-awake.system.test.ts`           |
| 11.34 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.35 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |
| 11.36 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                               |

#### §12

| Line  | Status | Verdict                       | Evidence                                                                                 |
| ----- | ------ | ----------------------------- | ---------------------------------------------------------------------------------------- |
| 12.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                         |
| 12.2  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                        |
| 12.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                         |
| 12.4  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                         |
| 12.8  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                         |
| 12.9  | ✓      | CONFORMS                      | `packages/runtime/src/backup.ts`, `apps/cli/test/backup-recovery-dogfood.system.test.ts` |
| 12.11 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                        |
| 12.12 | ✓      | CONFORMS                      | `apps/cli/build.ts:102` (Bun compile)                                                    |
| 12.15 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                        |

#### §13

| Line  | Status | Verdict                       | Evidence                                                                                                                                                                                                                                                                                  |
| ----- | ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13.1  | ✓      | CONFORMS                      | `packages/runtime/src/trust.ts:7`                                                                                                                                                                                                                                                         |
| 13.2  | ✓      | CONFORMS                      | `packages/plugin-host/src/isolation/isolated-plugin.ts:107` (network denial fails closed)                                                                                                                                                                                                 |
| 13.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                                                                          |
| 13.4  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                                                                          |
| 13.5  | ✓      | CONFORMS                      | `packages/kernel/test/approval.test.ts:27` (forger plugin)                                                                                                                                                                                                                                |
| 13.6  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                                                                          |
| 13.7  | ✓      | DRIFT                         | Node 24 `--permission` has no network switch; default code.run relies on a vm context with deleted globals, “not a security boundary” (`plugins/codemode/README.md:95`, `plugins/codemode/src/sandbox-runner.ts:59`); the OS wrapper is opt-in, unlike isolated plugins which fail closed |
| 13.8  | ◐      | CONFORMS (partial, as stated) | feature `tools-core/sandboxed-shell` → `plugins/tools-core/test/sandbox.test.ts`                                                                                                                                                                                                          |
| 13.13 | ◐      | CONFORMS (partial, as stated) | feature `secret-stores/backends` → `plugins/secret-stores/test/backends.test.ts`                                                                                                                                                                                                          |
| 13.14 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                                                                                                                                                                                          |
| 13.15 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                                                                                                                                                                                         |

#### §14

| Line  | Status | Verdict                       | Evidence                                                                               |
| ----- | ------ | ----------------------------- | -------------------------------------------------------------------------------------- |
| 14.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                       |
| 14.2  | ✓      | CONFORMS                      | `plugins/observability/src/otlp.ts:37`, `verification/src/checks/otlp-collector.ts`    |
| 14.3  | ◐      | CONFORMS (partial, as stated) | feature `observability/analytics` → `plugins/observability/test/analytics.test.ts`     |
| 14.4  | ✓      | CONFORMS                      | feature `observability/run-inspector` → `plugins/observability/test/inspector.test.ts` |
| 14.5  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                      |
| 14.6  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                       |
| 14.7  | ✓      | CONFORMS                      | feature `self-improve/retro` → `plugins/self-improve/test/retro.test.ts`               |
| 14.8  | ◐      | CONFORMS (partial, as stated) | feature `leftovers/owned` → `plugins/leftovers/test/owned.test.ts`                     |
| 14.9  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                       |
| 14.11 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                       |

#### §15

| Line  | Status | Verdict                       | Evidence                                                 |
| ----- | ------ | ----------------------------- | -------------------------------------------------------- |
| 15.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                         |
| 15.2  | ✓      | CONFORMS                      | `plans/15-inspiration.md`, `COMPARISON.md`               |
| 15.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                         |
| 15.4  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here        |
| 15.5  | ✓      | UNVERIFIED                    | no evidence located in this pass                         |
| 15.8  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here        |
| 15.9  | ✓      | UNVERIFIED                    | no evidence located in this pass                         |
| 15.10 | ✓      | UNVERIFIED                    | no evidence located in this pass                         |
| 15.11 | ◐      | CONFORMS (partial, as stated) | feature `drop/secret` → `plugins/drop/test/seal.test.ts` |

#### §16

| Line  | Status | Verdict                       | Evidence                                                                                                                       |
| ----- | ------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 16.1  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.2  | ✓      | DRIFT                         | `node --run features:check`: 356 “surface evidence is missing” warnings (web/cli/tui surfaces with no screenshot or recording) |
| 16.3  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.4  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.5  | ✓      | CONFORMS                      | `evals/` harness (`evals/results/*scripted_dry-run*`); real-model numbers are plans/17 row M5                                  |
| 16.7  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                              |
| 16.8  | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.9  | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                              |
| 16.10 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.13 | ✓      | CONFORMS                      | `tooling/knip/main.ts:8`, `tooling/knip/caps.json`                                                                             |
| 16.14 | ✓      | CONFORMS                      | `tooling/lint-ratchet/main.ts:9`                                                                                               |
| 16.15 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.16 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.17 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.18 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.19 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.20 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                              |
| 16.21 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.22 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.23 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.24 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.25 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.27 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.28 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                              |
| 16.29 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.30 | ◐      | CONFORMS (partial, as stated) | feature `cache/shared-cache` → `plugins/cache/test/cache.test.ts`                                                              |
| 16.31 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.32 | ✓      | CONFORMS                      | feature `events-bus/cheap-wait` → `plugins/events-bus/test/bus.test.ts`                                                        |
| 16.33 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.34 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.35 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.36 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                              |
| 16.37 | ◐      | CONFORMS (partial, as stated) | feature `threads/model` → `plugins/agent-loop/test/model-visibility.test.ts`                                                   |
| 16.38 | ✓      | UNVERIFIED                    | no evidence located in this pass                                                                                               |
| 16.40 | ◐      | CONFORMS (partial, as stated) | feature `thread-notify/child-question-goal-notices` → `plugins/thread-notify/test/events.test.ts`                              |
| 16.41 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                              |
| 16.43 | ◐      | CONFORMS (partial, as stated) | missing: clause names the gap; not re-proven here                                                                              |

## AGENTS.md golden rules

| #   | Rule                                        | Verdict       | Evidence                                                                                                                                                                              |
| --- | ------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Everything is a plugin; any combination off | DRIFT         | `verification/src/plugin-off/matrix.ts:79` `knownBroken['all-off'] = ['recover']`; `plans/work/any-plugin-off.md` S3 `DECIDED`, S4–S6 open; VISION 1.30 (shell regions as slots) ○    |
| 2   | Everything is configurable                  | CONFORMS      | settings registry over each built-in's Schema (`plugins/config/src/registry.ts`); `tooling/obvious/test/settings.test.ts` green after this batch                                      |
| 3   | Exposed on every channel                    | CONFORMS      | `apps/cli/test/generated.test.ts`, `apps/cli/test/exposed-impls.test.ts`, `apps/web/test/palette-tools.system.test.ts`, `plugins/mcp/src/surface.ts:17`                               |
| 4   | Plugins effortless to manage                | CONFORMS      | `plugins/plugin-manager/test/manager.test.ts`, `plugins/plugin-manager/test/packs.test.ts`, onboarding `apps/cli/src/commands/setup.ts:1`                                             |
| 5   | Configuration is portable                   | CONFORMS      | `plugins/config/src/contracts.ts:295` (`config.export`), `ConfigShare` in `plugins/config/test/config.test.ts`                                                                        |
| 6   | Runs anywhere                               | DRIFT         | VISION 12.2 and 12.15 ◐: host-only capabilities (the child-process code-mode sandbox) have no Workers implementation                                                                  |
| 7   | Subscriptions through official CLIs         | CONFORMS      | runtimes wrap the CLIs (`plugins/agent-runtimes/src`); evals copies a CLI's credential file into a per-run profile and never reads it for a token (`plugins/evals/src/options.ts:25`) |
| 8   | Know the competition                        | CONFORMS      | `plugins/watchtower`, `plans/15-inspiration.md`, generated `COMPARISON.md`                                                                                                            |
| 9   | Proof per feature                           | DRIFT         | `node --run features:check`: 356 “surface evidence is missing” warnings; the gate only warns                                                                                          |
| 10  | Fast and lean                               | CONFORMS      | `apps/cli/test/help-no-boot.test.ts`, `apps/cli/test/bootstrap-imports.test.ts`, `apps/cli/test/cold-home-startup-bench.test.ts`; VISION 16.7 ◐ for warm start                        |
| 11  | Obvious or guided                           | DRIFT → fixed | `node --run obvious:check` red on main (9 placeholder settings); 4 files, 18 tests green after this batch                                                                             |
| 12  | The UI is a thin view                       | MISSING       | no audit; VISION 10.81 ○ (“an audit and its fixes”); `plans/work/web-ui-ownership-audit.md` is the open inventory                                                                     |
| 13  | Nothing outlives its owner                  | CONFORMS      | `plugins/leftovers`, `tooling/test-leaks/leaks.ts`; VISION 14.8 ◐ names the remaining kinds                                                                                           |
| 14  | Long and remote jobs resume                 | CONFORMS      | `plugins/runs/test/crash.system.test.ts:109`; host-crash recovery across remote jobs is VISION 7.19 ○                                                                                 |
| 15  | One concern, one system                     | DRIFT         | two “ago” formatters (`packages/runtime-contracts/src/text.ts:17`, `plugins/timestamps/src/clock.ts:21`); VISION 1.32 ○ lists eight more duplicate families                           |
| 16  | Declared as data                            | UNVERIFIED    | no plugin-id special case found by grep in `apps/web/src/web/shell`; S7 slot `when` as data is unbuilt (`packages/runtime-contracts/src/ui.ts:427` has no `when`)                     |
| 17  | History kept; destructive previews          | UNVERIFIED    | `confirm: true` with no default (`packages/runtime-contracts/src/schema-fields.ts:21`); no test proves every destructive op previews without its opt-in                               |
| 18  | Tests and experiments never touch live data | UNVERIFIED    | `tooling/test-leaks/leaks.ts:266` skips live homes; verify-maocode uses a scratch home; no gate refuses a test that reads `~/.maocode`                                                |
| 19  | Unknown is not absent                       | UNVERIFIED    | `TextKit.age` answers `unknown` (`packages/runtime-contracts/src/text.ts:17`); no general check                                                                                       |

Architecture and Effect rules checked mechanically: no `node:*` import outside the five listed adapters and the test
that pins them (`packages/transport/test/no-node-imports.test.ts`); no `effect/unstable` import outside the antislop
fixture (`tooling/antislop/maocode/fixtures/bad/no-effect-unstable-import.ts`); XState from the catalog.

## PRINCIPLES.md

| Rule                                                        | Verdict    | Evidence                                                                                     |
| ----------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------- |
| Axiom 1 Everything is a plugin                              | DRIFT      | golden rule 1 row                                                                            |
| Axiom 2 Everything is an operation                          | CONFORMS   | `packages/kernel/src/operation.ts:44`; `mao ops list`                                        |
| Axiom 3 Local/distributed/durable/multiplayer-capable       | CONFORMS   | VISION §11, §7 ✓ rows (federation, durable runs)                                             |
| Axiom 4 Everything shareable, nothing implicitly shared     | CONFORMS   | `plugins/share-links`, `plugins/threads` permissions; team-space TV9 never-shared list       |
| Axiom 5 Max capabilities, min mandatory complexity          | UNVERIFIED | judgement, not checkable                                                                     |
| Arch 1 Composition over modification                        | CONFORMS   | `contribute(op)` phases, `packages/kernel/src/plan.ts`                                       |
| Arch 2 Contracts over implementations                       | CONFORMS   | `*/contracts.ts` per plugin                                                                  |
| Arch 3 Mechanism over policy                                | UNVERIFIED | —                                                                                            |
| Arch 4 One contract, many entry points                      | CONFORMS   | golden rule 3 row                                                                            |
| Arch 5 Everything has a default                             | CONFORMS   | VISION 2.22 offline first turn; settings defaults in the registry                            |
| Arch 6 Discoverable and programmable                        | CONFORMS   | `ops.list` / `ops.describe` (`apps/cli/src/cli.ts:137`)                                      |
| Arch 7 Dynamic by default                                   | CONFORMS   | hot reload, `packages/conformance/src/runtime-checks.ts:80`                                  |
| Arch 8 The system can extend itself                         | CONFORMS   | `plugins/plugin-manager/test/create.system.test.ts`                                          |
| Arch 9 Uniform semantics, specialized execution             | DRIFT      | golden rule 6 row                                                                            |
| Arch 10 Compatibility at the boundaries                     | CONFORMS   | `plugins/dsh-compat`, `plugins/external-hooks`, `plugins/acp`                                |
| Arch 11 No privileged first-party behaviour; any plugin off | DRIFT      | golden rule 1 row                                                                            |
| Arch 12 A capability the user has, the agent gets           | CONFORMS   | generated agent tools from the registry (`apps/cli/test/generated.test.ts`)                  |
| Arch 13 Declared as data                                    | UNVERIFIED | golden rule 16 row                                                                           |
| Dist 1 Decentralized                                        | CONFORMS   | `plugins/federation`, `plugins/relay`                                                        |
| Dist 2 Identity independent of location                     | CONFORMS   | VISION 11.1/11.3 ✓; `plugins/federation/src/peer-client.ts:32`                               |
| Dist 3 Ownership, hosting, execution independent            | CONFORMS   | VISION 11.21 remote agent, thread stays home                                                 |
| Dist 4 State is explicit                                    | UNVERIFIED | —                                                                                            |
| Dist 5 Consistency where necessary                          | UNVERIFIED | storage guarantees are VISION 12.7 ○                                                         |
| Dist 6 Portable by design                                   | CONFORMS   | `config.export`, `packages/runtime/src/backup.ts`; whole-install migration is VISION 12.10 ○ |
| Exec 1 Durable by construction                              | CONFORMS   | golden rule 14 row                                                                           |
| Exec 2 Failure is a normal path                             | CONFORMS   | `apps/cli/test/obvious.test.ts` (hint on every error)                                        |
| Exec 3 Degrade gracefully                                   | DRIFT      | golden rule 1 row (`all-off` cannot recover)                                                 |
| Exec 4 Prefer reversible decisions                          | CONFORMS   | `plugins.revert`, `packages/plugin-host/test/revert.test.ts`                                 |
| Exec 5 Move computation, not data                           | CONFORMS   | VISION 11.15 snapshot deltas                                                                 |
| Exec 6 History kept, not rewritten                          | UNVERIFIED | golden rule 17 row                                                                           |
| Sec 1 Secure by construction                                | DRIFT      | code mode's network denial is opt-in (VISION 13.7), unlike isolated plugins                  |
| Sec 2 Every side effect accountable                         | CONFORMS   | VISION 6.3 delegation chain                                                                  |
| Sec 3 Observable by default                                 | CONFORMS   | `plugins/observability`, `mao traces`, `plugins/activity`                                    |
| Sec 4 Explicit over implicit                                | UNVERIFIED | —                                                                                            |
| Sec 5 Credentials are references                            | CONFORMS   | `secret:ALIAS` schemas (`plugins/cache/src/settings.ts:5`); VISION 13.3 ✓                    |
| Perf 1 Performance is a feature                             | CONFORMS   | `bench/`, budgets in plans/03                                                                |
| Perf 2 Pay only for what you use                            | CONFORMS   | lazy built-in loads (`apps/cli/test/exposed-lazy.test.ts`)                                   |
| Perf 3 Lazy by default                                      | CONFORMS   | same                                                                                         |
| Perf 4 Incremental over exhaustive                          | CONFORMS   | VISION 16.31/16.41 paged thread reads, TUI tail rebuild                                      |
| Perf 5 Cache by correctness                                 | CONFORMS   | content-addressed gate cache (`tooling/gate-cache`)                                          |
| Perf 6 Parallelize independent work                         | CONFORMS   | VISION 3.28 batched read-only tool calls                                                     |
| Perf 7 Bound everything                                     | UNVERIFIED | —                                                                                            |
| Perf 8 Optimize the common path                             | CONFORMS   | `packages/kernel/test/operations.test.ts:34`                                                 |
| Perf 9 Measure, don't assume                                | CONFORMS   | `bench/*` with recorded results                                                              |
| Eng 1 Long term, not hypothetical                           | UNVERIFIED | judgement                                                                                    |
| Eng 2 Reuse before reinventing                              | CONFORMS   | `plans/15-inspiration.md`                                                                    |
| Eng 3 Invalid states unrepresentable                        | UNVERIFIED | —                                                                                            |
| Eng 4 Every error says how to recover                       | CONFORMS   | `apps/cli/test/obvious.test.ts`, `plugins/mcp/test/obvious.test.ts`                          |
| Eng 5 Correctness is verifiable                             | DRIFT      | golden rule 9 row                                                                            |
| Eng 6 Interoperability                                      | CONFORMS   | VISION 1.20 language-neutral contracts                                                       |
| Eng 7 No artificial limitations                             | UNVERIFIED | —                                                                                            |
| Eng 8 Simple to use, powerful to extend                     | UNVERIFIED | —                                                                                            |
| Eng 9 Obvious by default                                    | CONFORMS   | `node --run obvious:check` green after this batch                                            |
| Eng 10 One concern, one system                              | DRIFT      | golden rule 15 row                                                                           |
| Eng 11 Tests and experiments never touch live data          | UNVERIFIED | golden rule 18 row                                                                           |
| Eng 12 Unknown is not absent                                | MISSING    | no check enforces it; this report follows it by hand                                         |

## `DECIDED` rows in plans/work

Re-checked 2026-12-06: the r19-research rows below that read MISSING landed later the same day and the plan is retired:
the `role:<preset>` memory scope (`plugins/memory/src/contracts.ts`), the tailscale plugin (`plugins/tailscale`, slice
1), Open in editor (`plugins/host-open`), `codemode.prestart` (`plugins/codemode/src/contracts.ts`) and the DSH secret
backend (`plugins/ai-accounts/src/dsh-credentials.ts`); the land button in the header is ⚠ not re-checked.

`web-thread-ux.md` is the web lead's and was skipped. Rows that only record a past finding (`cleanup-2026-12-05.md`,
`composition-audit-2.md` status lines, `README.md` index) are not product claims and are left out.

| Plan                        | Row                                                                   | Verdict            | Evidence                                                                                                                                                                                                                       |
| --------------------------- | --------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| any-plugin-off              | S3 core keeps minimal enable/disable/list                             | MISSING            | `verification/src/plugin-off/matrix.ts:79` still lists `recover` as known broken                                                                                                                                               |
| account-budgets             | `quotaShare` over a period                                            | MISSING            | no `quotaShare` in the tree; the row itself says “not built”                                                                                                                                                                   |
| account-budgets             | next N windows (`windows: N`)                                         | MISSING            | same                                                                                                                                                                                                                           |
| account-budgets             | engine design                                                         | UNVERIFIED         | depends on the two rules above                                                                                                                                                                                                 |
| agent-profiles-and-evals    | templates owned by `agents`, `agents.save { from }`                   | CONFORMS           | `plugins/agents/src/plugin.ts:18`, `plugins/agents/test/templates.test.ts`                                                                                                                                                     |
| agent-profiles-and-evals    | template = role + route list                                          | CONFORMS           | `plugins/agents/src/options.ts` `AgentTemplate.routes`                                                                                                                                                                         |
| agent-profiles-and-evals    | presets model-free, `tools.rules` refusals                            | CONFORMS           | `plugins/agent-presets/src/builtin-presets.ts:38`                                                                                                                                                                              |
| agent-profiles-and-evals    | executor restrictions, `tools.sandbox` enforce                        | CONFORMS           | same                                                                                                                                                                                                                           |
| agent-profiles-and-evals    | planner and executor routes                                           | CONFORMS           | `plugins/agents/src/templates.ts:21`                                                                                                                                                                                           |
| agent-profiles-and-evals    | Sol route per account (`prefer`)                                      | CONFORMS           | `plugins/agents/src/options.ts` `ListedRoute.prefer`                                                                                                                                                                           |
| agent-profiles-and-evals    | roles `qa-tester` and `lead`                                          | CONFORMS           | `plugins/agents/src/templates.ts`, `apps/cli/artifacts/agents-templates.txt`                                                                                                                                                   |
| agent-profiles-and-evals    | `evals` plugin off by default, cost-gated                             | CONFORMS           | `plugins/evals/src/builtin.ts:14`, `plugins/evals/src/contracts.ts:129`                                                                                                                                                        |
| adapters                    | local hosted proof only                                               | CONFORMS           | `deploy/test/fixtures/hosted-worker.ts`                                                                                                                                                                                        |
| config-compose              | `use` composition                                                     | CONFORMS           | `plugins/config/src/profiles.ts:554`                                                                                                                                                                                           |
| ci-providers                | rows 1–12 (one workflow, one switch, inline installs)                 | CONFORMS           | `.github/scripts/ci-provider.sh:3`                                                                                                                                                                                             |
| ci-providers                | L1–L10 three lanes, throttle                                          | CONFORMS           | `tooling/ci-circleci/throttle.ts:23`                                                                                                                                                                                           |
| ci-providers                | U1–U7 unit selection baselines                                        | CONFORMS           | `.github/scripts/unit-shard.sh:6`                                                                                                                                                                                              |
| composition                 | settings Schema read before any plugin loads                          | CONFORMS           | `packages/runtime/src/builtins.ts:119` (`configSchema`)                                                                                                                                                                        |
| effect-ui-phase4            | one plugin UI API version                                             | CONFORMS           | pre-release rule; no versioned API in `packages/web-plugin`                                                                                                                                                                    |
| effect-ui-phase4            | make-before-break reload of a plugin body                             | CONFORMS           | VISION 16.27 ✓; `apps/web/test` reload tests                                                                                                                                                                                   |
| fleet-priorities            | order of the next batches; 9.16, 9.17, 5.28, 7.19, 3.30 high priority | CONFORMS           | an ordering decision; the VISION lines stay ○ as recorded                                                                                                                                                                      |
| dsh-gap                     | terminal panel (rank 1)                                               | CONFORMS           | `plugins/terminal/src/plugin.ts:12` (VISION 10.107 still ○)                                                                                                                                                                    |
| dsh-gap                     | viewed files (rank 2)                                                 | CONFORMS           | `reviews.markViewed` (VISION 5.15 has no glyph)                                                                                                                                                                                |
| fleet-update                | 1 verify binary against SHA256SUMS and attestations                   | CONFORMS           | `releases.verify` (`apps/cli/src/exposed/builtin-operations.gen.ts:328`)                                                                                                                                                       |
| fleet-update                | 2 LKG store for activation and rollback                               | CONFORMS           | `apps/cli/src/lkg/`                                                                                                                                                                                                            |
| fleet-update                | 3 each machine runs its own update after a grant                      | CONFORMS           | VISION 11.34 ◐                                                                                                                                                                                                                 |
| fleet-update                | 4 `harness.fleetPlan` / `fleetUpdate`                                 | CONFORMS           | `plugins/mcp/src/harness-exposures.ts`                                                                                                                                                                                         |
| forge-decision              | A11 reject, S9 keep F1/F5                                             | CONFORMS           | decisions about existing code; nothing to build                                                                                                                                                                                |
| os-sandbox                  | bwrap contract, Linux implementation                                  | CONFORMS           | `plugins/tools-core/src/sandbox.ts:10`                                                                                                                                                                                         |
| notifications               | `web.access-request` match code + one-click decide                    | CONFORMS           | `plugins/web-auth/src/store.ts:69`; VISION 6.20 ◐                                                                                                                                                                              |
| intqueue                    | Chunk D batches with bisection                                        | CONFORMS           | `plugins/integration-queue/src/plugin.ts:469`                                                                                                                                                                                  |
| multiplayer                 | D1 presence publishing, hide                                          | CONFORMS           | `plugins/presence/test/watching-ui.test.ts`                                                                                                                                                                                    |
| multiplayer                 | D2 follow moves focus, not layout                                     | UNVERIFIED         | no `presence.follow`-style operation found                                                                                                                                                                                     |
| multiplayer                 | D3 follow an agent run                                                | UNVERIFIED         | same                                                                                                                                                                                                                           |
| multiplayer                 | D4 `comments` plugin with an audience                                 | MISSING            | no `@maocode/comments`, no `comments.*` operation                                                                                                                                                                              |
| multiplayer                 | D5 `comment` right and commenter role                                 | MISSING            | `plugins/members/src/contracts.ts:10` rights are read, queue, steer, approve, manage                                                                                                                                           |
| multiplayer                 | D6 approval race “Already approved by …”                              | MISSING            | no such message in the tree                                                                                                                                                                                                    |
| multiplayer                 | D7 no force-follow                                                    | CONFORMS           | nothing to build                                                                                                                                                                                                               |
| multiplayer                 | D8 shared composer, each send shows its author                        | CONFORMS           | VISION 6.14 ✓, 6.21 ◐                                                                                                                                                                                                          |
| multiplayer                 | D10 cross-installation presence after M1–M5                           | CONFORMS           | an ordering decision                                                                                                                                                                                                           |
| plugin-ui                   | adopt Pele's split `pele/lazy` API                                    | UNVERIFIED         | not located in this pass                                                                                                                                                                                                       |
| ownership-round-2           | S1 exposure contract location                                         | CONFORMS           | `toolsExposed` from `@maocode/mcp/contracts` (`packages/conformance/src/runtime-checks.ts:3`)                                                                                                                                  |
| plugin-ui-kit-and-slots     | S12 `./ui-parts` as optional dependency                               | CONFORMS           | `plugins/ai-accounts/package.json:21`                                                                                                                                                                                          |
| plugin-ui-kit-and-slots     | S7 slot item `when` as data                                           | MISSING            | `SlotItem` has no `when` (`packages/runtime-contracts/src/ui.ts:427`)                                                                                                                                                          |
| plugin-ui-kit-and-slots     | S9 one “ago” helper at `@maocode/web-plugin/relative-time`            | MISSING            | no such export; two helpers (golden rule 15 row)                                                                                                                                                                               |
| session-lifetime            | 8 h idle, 7 d max                                                     | CONFORMS           | `plugins/web-auth/src/store.ts:177`                                                                                                                                                                                            |
| queue-audit                 | terminal panel, viewed files                                          | CONFORMS           | see dsh-gap rows                                                                                                                                                                                                               |
| self-improve                | A4 retro charged to its own participant, a daily ceiling              | CONFORMS           | `plugins/self-improve/src/settings.ts:106`                                                                                                                                                                                     |
| remote-edits                | return path and apply in `plugins/fleet`                              | CONFORMS           | `plugins/fleet/src/apply-edits.ts:9`                                                                                                                                                                                           |
| r19-research                | 1 per-role memory scope `role:<preset>`                               | MISSING            | no `role:` scope in `plugins/memory/src`                                                                                                                                                                                       |
| r19-research                | 2 Tailscale plugin, off by default                                    | MISSING            | no tailscale plugin (`plugins/` list)                                                                                                                                                                                          |
| r19-research                | 3 Open in editor + land button in header actions                      | MISSING            | no `Open in editor` in the tree                                                                                                                                                                                                |
| r19-research                | 4 pre-started codemode sandbox behind a setting                       | MISSING            | none in `plugins/codemode/src`                                                                                                                                                                                                 |
| r19-research                | 6 planner Sol route per account                                       | CONFORMS           | agents templates `prefer`                                                                                                                                                                                                      |
| r19-research                | 7 DSH secret backend, on by default                                   | MISSING            | no DSH backend in `plugins/secret-stores/src` or `plugins/secret-vaults/src`                                                                                                                                                   |
| ui-parity                   | T2 configure and revert a plugin from the TUI                         | CONFORMS           | VISION 10.36 ✓ (Plugins screen)                                                                                                                                                                                                |
| thread-list                 | 1 `threads.facts` batched read                                        | CONFORMS           | `plugins/inbox/src/thread-facts.ts`                                                                                                                                                                                            |
| thread-list                 | 2 `threads.mark` pin, done, snooze per reader                         | CONFORMS           | `plugins/threads/src/store.ts:138` (`thread_marks`)                                                                                                                                                                            |
| thread-list                 | 3 sections Pinned/Active/Idle/Done/Archived                           | CONFORMS           | `plugins/threads/src/ui/thread-list.ts`                                                                                                                                                                                        |
| thread-list                 | 4 pinned beats done; snooze options                                   | UNVERIFIED         | marks exist; the fold rule was not traced                                                                                                                                                                                      |
| tui-ux                      | 1 drafts isolated by thread                                           | CONFORMS           | `apps/tui/src/hot/durable.ts:2` (`DraftHistory`); VISION 10.43 ◐                                                                                                                                                               |
| tui-ux                      | 4 no per-turn usage inference                                         | CONFORMS           | a “do not” decision                                                                                                                                                                                                            |
| tui-ux                      | 5 full width below 80 columns                                         | CONFORMS           | VISION 10.43 ◐ (one pane policy)                                                                                                                                                                                               |
| ui-control-commands         | two counters, two names                                               | CONFORMS           | `plugins/webmcp/src/contracts.ts:162`                                                                                                                                                                                          |
| team-space                  | §4 design (TV1–TV14)                                                  | CONFORMS (partial) | `RepoKey` (`plugins/team/src/contracts.ts`), `joinPolicy`, `members.request`/`members.decide` (`plugins/team/src/requests.ts`), ask-to-steer (`plugins/team/src/steer.ts`), `runs.elsewhere` (`plugins/runs/src/elsewhere.ts`) |
| team-space                  | TV12 team switcher in web Team panel and TUI `/team`                  | MISSING            | none found; VISION 6.27 ◐ says so                                                                                                                                                                                              |
| visual-editing              | `webmcp.autoPair` on by default, loopback only                        | CONFORMS           | `plugins/webmcp/src/plugin.ts:79`                                                                                                                                                                                              |
| visual-editing              | folded banner is one status-bar icon                                  | UNVERIFIED         | not traced                                                                                                                                                                                                                     |
| webmcp-research             | human-confirmed pairing, documented                                   | CONFORMS           | VISION 10.48 ◐                                                                                                                                                                                                                 |
| web-polish-phase            | link to the panel, not duplicate                                      | UNVERIFIED         | not traced                                                                                                                                                                                                                     |
| web-polish-phase            | every auth surface …; Host guard on `/web/local` only                 | UNVERIFIED         | not traced                                                                                                                                                                                                                     |
| web-polish-phase            | thread list and new-thread as panel kinds; `page.thread.new`          | CONFORMS           | `apps/web/src/web/shell-actions.ts` (`page.thread.new`)                                                                                                                                                                        |
| web-keyboard-and-navigation | `Alt+↑`/`Alt+↓` previous/next thread, also from the composer          | CONFORMS           | `apps/web/src/web/ui-control/key-bindings.ts`                                                                                                                                                                                  |
| web-load-and-fetch          | request dedup and batching                                            | MISSING            | VISION 10.108 ○; no in-flight dedup in the page client                                                                                                                                                                         |
| web-load-and-fetch          | handshake sends each operation's kind                                 | CONFORMS           | `packages/transport/src/server.ts:725`                                                                                                                                                                                         |
| additions-2026-12-04        | “Run in terminal” once the terminal plugin lands                      | UNVERIFIED         | terminal plugin landed; the action was not traced                                                                                                                                                                              |
