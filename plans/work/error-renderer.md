# Plan: one plain-words error renderer

Status (2026-11-29): **In progress**. Chunks below land as separate commits.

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

## 4. Chunks, in order

1. `feat(kernel): decode any failure into one plain-words error view` — `plain-error.ts`, export from `index.ts`,
   failing-first tests for the five required cases (domain error, Schema decode failure, missing binary, refused
   permission, disabled plugin's command) asserting one sentence, one next step, and no internal identifier.
2. `fix(cli): render one plain error per failure` — CLI renderer on the view, `detail` in `--json` and `--verbose`,
   `turn-render`/`headless` stop repeating the reason, `stateFailure` names `mao runs retry <id>`,
   `config set` stops printing the Schema path. Re-record `turn-render`, `models-cli`, `cli` baselines it changes.
3. `fix(tui): show one plain error line` — `commands.ts` on the view; screen baselines re-recorded.
4. `fix(web): describe failures in plain words` — `web-plugin/errors.ts` on the view; `apps/web/test/errors.test.ts`.
5. `fix(mcp): render one plain error for a failed tool call` — `errorResult` on the view; `plugins/mcp` tests.
6. `fix(checkpoints): log a failed checkpoint in one line` — no stack, cause kept at `Debug`.

## 5. Gates

`node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
`pnpm exec vitest run apps/cli/test apps/tui/test apps/web/test plugins/mcp/test packages/kernel/test` plus each
touched file's own test. Never the full suite.
