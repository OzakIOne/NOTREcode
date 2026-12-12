# Picker search over the words a row shows: captures

The agent and model picker (`apps/web/src/web/views/picker.ts`, drawn by `picker-component.ts`) on the real app, one
fixture, four cells: desktop light, phone light, desktop dark, phone dark. Each cell types two queries into the picker's
own search field: one that names an agent plus the model under it, and one that names a model plus the "no account"
beside it. Both are what a person reads on the row, so both must find it.

| File                                   | Viewport | Scheme | Theme     | Query typed                    | What it settles on                                                            |
| -------------------------------------- | -------- | ------ | --------- | ------------------------------ | ----------------------------------------------------------------------------- |
| `desktop-light-01-agent-and-model.png` | 1280×800 | light  | `default` | `default scripted`             | `Agents` → `default` (`scripted/default`), then `Models` → `scripted/default` |
| `desktop-light-02-no-account.png`      | 1280×800 | light  | `default` | `openai/gpt-5-mini no account` | one dimmed row, `openai/gpt-5-mini` · `openai · no account`                   |
| `phone-light-01-agent-and-model.png`   | 390×844  | light  | `default` | `default scripted`             | the same two groups                                                           |
| `phone-light-02-no-account.png`        | 390×844  | light  | `default` | `openai/gpt-5-mini no account` | the same dimmed row                                                           |
| `desktop-dark-01-agent-and-model.png`  | 1280×800 | dark   | `default` | `default scripted`             | the same, after `mao config set web.theme '{"mode":"dark","name":"default"}'` |
| `desktop-dark-02-no-account.png`       | 1280×800 | dark   | `default` | `openai/gpt-5-mini no account` | the same                                                                      |
| `phone-dark-01-agent-and-model.png`    | 390×844  | dark   | `default` | `default scripted`             | the same                                                                      |
| `phone-dark-02-no-account.png`         | 390×844  | dark   | `default` | `openai/gpt-5-mini no account` | the same                                                                      |

Shot on a scratch home with the scripted model (no tokens, no provider key, `HOME` inside the scratch dir —
`NOTRECODE_VERIFY_DIR=/private/var/folders/jb/x2w11tmx6ms927w6mrks79tw0000gn/T/maocode-verify-FIypgR`, evidence in
`/tmp/gg6-evidence`), commit `de34d04c7`, one `up` … one `down` for all four cells. Fixture through the operations, not
the page: the stock catalog of a fresh home (`agents list` → `default` on `scripted/default`; `models list` → the
`scripted/default` and `offline/default` ready rows and the provider rows marked `no account`).

Read from the page in the same run, both viewports: with `default scripted` the list keys are
`['agent:default', 'model:scripted/default']`; with `openai/gpt-5-mini no account` it is `['model:openai/gpt-5-mini']`
and that row's button is `disabled`; two arrow presses (`ArrowDown`, then `ArrowUp`) leave no row `data-active="true"`,
so the unavailable row the query found is still skipped.

Gap: `shot` types nothing, so these cells come from Playwright driving the same scratch instance directly (open
`[id$="model-chip"]`, `fill('#picker-search', …)`, read `#picker-list button[data-value]`, screenshot). The arrow skip
has no visible change to photograph — nothing highlights — so it is recorded as the DOM read above and as
`apps/web/test/picker-visible-terms.test.ts`, not as a ninth file. A 360 px dock pane is not part of this change: the
picker is a fixed overlay of the shell, not a dock pane's content.
