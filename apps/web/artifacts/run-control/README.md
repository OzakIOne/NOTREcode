# Approval card: captures

The run control's approval card (`apps/web/src/web/views/run-control-component.ts`) on the real app, one fixture, four
cells: desktop light, phone light, desktop dark, phone dark. A headless turn calls `shell.run` under approval mode
`ask`, so the run parks and the card asks; nothing is approved, so the cell shows exactly what a person finds.

| File                | Viewport | Scheme | Theme     | Seed                                                                                                     | Actions                                                                       | Settled on (`--expect`) |
| ------------------- | -------- | ------ | --------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------- |
| `desktop-light.png` | 1280×800 | light  | `default` | `up --turns` with one `shell_run {command: "echo approval-card"}` turn; `mao threads new`, then `mao -p` | `--select '[data-thread="7a8543ed-0aab-417a-9919-515e8b679c78"]'`             | `Allow`                 |
| `phone-light.png`   | 390×844  | light  | `default` | the same                                                                                                 | `--phone-tap Threads`, then the same `--select`                               | `Allow`                 |
| `desktop-dark.png`  | 1280×800 | dark   | `default` | the same                                                                                                 | the same, after `mao config set web.theme '{"mode":"dark","name":"default"}'` | `Allow`                 |
| `phone-dark.png`    | 390×844  | dark   | `default` | the same                                                                                                 | the same, still dark                                                          | `Allow`                 |

Shot with `node verification/src/scratch/main.ts` on a scratch home with the scripted model (no tokens,
`NOTRECODE_VERIFY_DIR=/tmp/maocode-verify-uZWmX3`, evidence in `verification/results/scratch/x3`, gitignored), commit
`a307a89e`, one `up` … one `down` for all four cells.

What the pair shows: at 1280 the two answers share one end-aligned row; at 390 they stack, each the card's full width
and 44 px tall, Reject above Approve in the order the keyboard walks. The card's reason line and the tool's name read at
both widths, and nothing takes focus, so no answer is pre-chosen.

Gaps. The tool's arguments fold after three lines behind one `<details>`, and `Format.summarizeInput` flattens a call
into one clipped line today, so no capture can show the fold: `apps/web/test/run-control-phone.effect.test.ts` proves it
with a six-line summary. The advisory note P9 would put above the buttons is not captured because it has not landed on
`PendingApproval` (`plugins/runs/src/run-schemas.ts` carries `key`, `reason`, `onReject` only), so the card draws no
level and no sentence yet. `shot` presses nothing but clicks, so pressing "Show N more lines" and finding the rest is a
keyboard cell this pair does not cover.
