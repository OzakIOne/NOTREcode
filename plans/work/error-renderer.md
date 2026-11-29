# Plan: one plain-words error renderer

Status (2026-11-29): **Landed on `g6-error-renderer`, seven commits**, rebased on `origin/main`
`5a7bdb1b`. The product chunks are `3d284a89` (the view), `c36bcf0d` (the four surfaces), `724bed02` (the missing
thing named), `b05413c9` (47 transcripts re-recorded), then two test fixes this rebase needed
(`fix(cli-test): re-sort a run's activities without dropping a line break`,
`test(cli): re-record the devices baselines the plain sentences changed`). Push still blocked: the
`github.com-maocode` key is read-only on this machine (`ERROR: The key you are authenticating with has been marked as
read only`), so the series travels as `~/patches/g6-error-renderer` plus `~/notes-g6-error-renderer.md`.

What the chunks changed from this plan: one commit per surface became one commit for all four surfaces (they share the
one view), `plain-error.ts` exposes a `PlainError` class rather than four exported functions (the `no-export-bag` lint
rule), and a tag's own words now name the sentence (`*NotFound`, `*Missing`, `*Exists`, `*Closed`, `*Unavailable`).

## 1. The three defects, reproduced

Base `origin/main` `2ca49879`. Each command run in a scratch `MAOCODE_HOME`.

1. **One failure, three stacked errors.** `MAOCODE_SCRIPTED_MODEL=<bad> mao -p "read it"` printed the same failure four times:
   `[run failed: ModelError: …]`, `run <id>: failed — ModelError: …`, `error: the turn ended failed: ModelError: …`,
   `hint: …`. The reason string is spliced into three of those lines (`turn-render.ts`, `commands/headless.ts:338`,
   `commands/headless.ts:371`).
2. **Internal names reach a person.** `mao threads show nope` → `ThreadNotFound (thread nope)`;
   `mao config set server.port nope` → `server.port: Expected number` + `at ["server"]["port"]` (a Schema path);
   `mao -p …` → a `WARN` with `CheckpointIoFailure`, `FileSystem.readDirectoryEntries` and six stack frames;
   the web's `describeError` → `OperationDenied: failed`; the failed-turn hint → `mao ops run runs.retry '{"runId":"…"}'`.
3. **No next step.** `OperationDenied: failed` (web) and `error: server.port: Expected number` both end there. The
   kernel fallbacks (`hint: … 'Fix the input or the environment the operation needs, then retry.'`) name nothing.

## 2. One decoded shape

`packages/kernel/src/plain-error.ts` → `errorView(error, { commandFor? }): ErrorView`

| Field     | Meaning                                                                                  |
| --------- | ---------------------------------------------------------------------------------------- |
| `code`    | stable: `not_found`, `refused`, `needs_approval`, `invalid_input`, `config_invalid`, `not_applied`, `failed` |
| `message` | one sentence, no `_tag`, no operation id, no Schema path, no stack                        |
| `next`    | exactly one next step: a command or a setting in the person's words                       |
| `detail`  | the cause as it arrived (tag, fields, stack): `--verbose`, `--json`, logs, never a reader  |

Rules: wire errors are decoded with the kernel Schemas, then each kind maps to its own plain sentence and one next
step (`mao approvals set-mode`, `mao runs approve`, `mao plugins list`, `mao runs retry`). An operation's own error
keeps its `message` (first line, `Tag:` prefix and ` — <hint>` tail stripped) and its own `hint` when that hint is a
command or setting; otherwise the kind's next step wins. `commandFor` turns an operation id into the command a person
types (the CLI passes its command table, so `threads.get` → `mao threads show`); without one the id is kebab-joined.

## 3. How each surface renders it

1. **CLI** `apps/cli/src/errors.ts`: `renderError` builds `CliFailure { code, message, hint: next, detail }`.
   `runMain` prints `error: <message>` + `hint: <next>`, plus `detail: <cause>` only with `--verbose`; `--json` keeps
   `{ schemaVersion, ok: false, error: { code, message, hint, detail } }`. The cause stays in the log line.
2. **TUI** `apps/tui/src/app/commands.ts`: `describe(error)` = `${message} → ${next}` (one banner row, one status row).
3. **Web** `packages/web-plugin/src/errors.ts`: `describeError` = `${message} ${next}` (one inline `role="alert"`).
4. **MCP** `plugins/mcp/src/server.ts`: `errorResult` text is `${message}\nnext: ${next}`; `structuredContent.error`
   keeps the encoded wire error, so the agent still reads the cause.

## 4. Chunks, as landed

1. `feat(kernel): decode any failure into one plain-words error view` (`3d284a89`) — `plain-error.ts`, the
   `PlainError` class, `index.ts` export, and the tests for the five required cases (domain error, Schema decode
   failure, missing binary, refused permission, disabled plugin's command): one sentence, one next step, and no
   internal identifier in either line.
2. `refactor(errors): route every surface through the plain error view` (`c36bcf0d`) — CLI (`errors.ts`, `cli.ts`,
   `caller.ts`, `remote.ts`, `exposed/call.ts`), TUI (`commands.ts`), web (`web-plugin/errors.ts`), MCP
   (`server.ts`), checkpoints warning, `config set` Schema path; `--json` carries `detail`, `--verbose` prints it.
3. `fix(errors): name what is missing, and keep the next step an operation wrote` (`724bed02`) — tag sentences,
   an error's own message wins over its tag, hints kept as written (placeholders and bare "Fix the input" replaced),
   CLI plugin recovery hint, transport exposure hint, federation/threads cause sniffing on `detail`.
4. `test(cli): re-record the transcripts the plain errors changed` (`b05413c9`) — 47 artifacts.
5. `fix(cli-test): re-sort a run's activities without dropping a line break` — the parity recorder re-joins the journal
   with one leading newline per entry, so an interleaving that commits a later entry first no longer records two
   entries on one line.
6. `test(cli): re-record the devices baselines the plain sentences changed` — the five relay refusals, which the plain
   sentence now ends with a full stop.

## 5. What is still red, and why

`pnpm exec vitest run apps/cli/test apps/tui/test`: 9 failed, 231 files passed. Every one of the nine reproduces on
pristine `origin/main` `5a7bdb1b` in `/tmp/g6-base`, or passes alone here:

1. `apps/cli/test/exposed-flag-descriptions.test.ts`, `w1.test.ts`, `threads-tree.test.ts` — same three fail on
   pristine `origin/main`: 9 undescribed flags over the cap, 55 built-ins against 49, and a handoff line that never
   prints. Pre-existing, not this series.
2. `apps/cli/test/build-targets`, `bundle-processes`, `cli.system`, `narrow-boot` `.system.test.ts` — same four fail
   on pristine `origin/main` here: they build the bundle, so they lose to the `apps/web/dist` build lock and to a
   chunk manifest that a concurrent build rewrote.
3. `apps/cli/test/build-web-assets.system.test.ts` and `apps/tui/test/screen-team.test.ts` — flaky only under the full
   parallel run (the same dist lock, and a snapshot that embeds the loopback port the run happened to get); both pass
   alone, and both pass on pristine `origin/main`.

The two failures the series itself had are fixed in it rather than pinned: `render-parity` lost a line break because
the recorder's activity sort re-joined entries of which only the first lacks a leading newline, and `remote-b5`
still recorded the pre-series wording of five relay refusals, which now end in the plain sentence's full stop (both
local and `--remote-url` print the same text, so that recording no longer depends on which one wrote last).

## 6. Gates

`node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
`pnpm exec vitest run apps/cli/test apps/tui/test apps/web/test plugins/mcp/test packages/kernel/test` plus each
touched file's own test. Never the full suite.
