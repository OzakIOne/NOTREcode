# Health actions: captures

The Health island (`apps/web/src/web/views/islands/health-component.ts`) as a Settings tab on the real app, one fixture,
four cells: desktop light, phone light, desktop dark, phone dark. Each row of the list shows its hint as text; a hint
that names a command in backticks draws that command as a 44 px copy button beside the row's Dismiss, so the fix is one
tap away. Every row carries Re-check (read the list again), the list carries Re-check all, and the doctor's checks come
back sorted: fails, then warns, then oks, then the checks that never ran.

| File                               | Viewport | Scheme | Theme     | Seed                                                                                                     | Actions                                                                       | Settled on (`--expect`) |
| ---------------------------------- | -------- | ------ | --------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------- |
| `health-actions-light-desktop.png` | 1280×800 | light  | `default` | two `health.report` entries: `usage.record` (hint names `mao doctor --fix`), `tracing.otlp` (prose only) | `--at '?settings=island:health'`, `--click 'Health'`                          | `mao doctor --fix`      |
| `health-actions-light-phone.png`   | 390×844  | light  | `default` | the same                                                                                                 | the same                                                                      | the same                |
| `health-actions-dark-desktop.png`  | 1280×800 | dark   | `default` | the same                                                                                                 | the same, after `mao config set web.theme '{"mode":"dark","name":"default"}'` | the same                |
| `health-actions-dark-phone.png`    | 390×844  | dark   | `default` | the same                                                                                                 | the same                                                                      | the same                |

Shot with `node verification/src/scratch/main.ts` on a scratch home with the scripted model (no tokens,
`NOTRECODE_VERIFY_DIR=/tmp/maocode-verify-yhNd5u`, one `up` … one `down` for all four cells), base commit `64a7fcc7c`. The
fixture is written through the operation, not the page:

```sh
mao ops run health.report '{"source":"usage.record","problem":"the usage write failed","hint":"Run \`mao doctor --fix\`, then retry the write from Settings › Health.","error":"SqlError: database is locked"}'
mao ops run health.report '{"source":"tracing.otlp","problem":"the export failed","hint":"Set an OTLP endpoint in Settings › Tracing, then retry the export."}'
```

The phone cell opens the Settings list first, so both cells click the `Health` row of that list (`--click 'Health'`);
the URL carries the section (`?settings=island:health`), which is what a link to it opens. What each capture shows:

- `usage.record` carries the copy button `mao doctor --fix` (44 px), Re-check and Dismiss, above its last error.
- `tracing.otlp`'s hint names no command, so it has Re-check and Dismiss and no empty copy button.
- `Re-check all` sits above the list; `Run doctor` sits below it.

Gaps: the clipboard write itself (the button copies the command, and the notice says `Copied …`) is proven by
`apps/web/test/health-actions.effect.test.ts` with a fake clipboard, not by a capture — Playwright's default context
grants no clipboard write, so a click here would prove the button, not the copy. The doctor's sorted report is captured
by no cell: the scratch home's doctor answers all `ok`, so ordering is proven by the test's four-status report.
