# claude-live fixtures

Recorded `claude -p` stream-json sessions, one scenario per file, sanitized. Recorded by
[poc/claude-live-capture](../../../../../poc/claude-live-capture/README.md), which has the scenario list, how to
re-record, and what the captures proved. The first `note` record of each file names the CLI version, host and model.

Each line is `{t, dir, data}`:

| `dir`             | `data`                                                                         |
| ----------------- | ------------------------------------------------------------------------------ |
| `spawn`           | the CLI's argv; a file with two spawns holds two processes (`--resume`)        |
| `stdin`           | a line written to the CLI                                                      |
| `stdout`          | a line the CLI printed                                                         |
| `model-request`   | a summary of one Messages API call (loopback only)                             |
| `note`            | a harness event: gate held or released, a timeout, the first record's metadata |
| `exit` / `stderr` | the process's end and its stderr                                               |

`fake-claude.mjs` is a fake `claude` for tests. Point `FAKE_CLAUDE_CAPTURE` at one file (and optionally
`FAKE_CLI_SPAWNS` at a file that counts starts) and put a shim named `claude` that runs it first on `PATH`, as
`apps/cli/test/repl-external-agent.system.test.ts` does with `fake-cli.mjs`. It waits for each recorded stdin line and
refuses (exit 70) a line of another type, priority or control subtype. It maps the recorded uuids and request ids onto
the live ones and prints the recorded stdout in order.
