# Grapheme-safe cuts: captures

`Format.clip` (`apps/web/src/web/format.ts`) is the one cut behind `Format.titleFrom` (a thread's title, 60 characters)
and `Format.summarizeInput` (a tool row's argument line, 80). It used to slice UTF-16 units, so a budget that ended
inside an astral emoji kept a lone surrogate and a cut between a base letter and its combining accent dropped the
accent. It now ends on an `Intl.Segmenter` grapheme boundary and reserves the last unit for the ellipsis only when it
clips. Proven by `apps/web/test/format-graphemes.test.ts`; these are the two surfaces on the real app.

One fixture on one scratch instance, four cells: desktop light, phone light, desktop dark, phone dark.

| File                          | Viewport | Scheme | Theme     | Seed                                                                          | Actions                                                       | Settled on (`--expect`) |
| ----------------------------- | -------- | ------ | --------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------- |
| `graphemes-light-desktop.png` | 1280×800 | light  | `default` | scripted model; first message `a`×58 + `🦊 tail` (title slot)                 | `--select '[data-thread^="d625d110"]'`                        | `Shell run`             |
| `graphemes-light-phone.png`   | 390×844  | light  | `default` | the same                                                                      | `--phone-tap Threads`, `--select '[data-thread^="d625d110"]'` | `Shell run`             |
| `graphemes-dark-desktop.png`  | 1280×800 | dark   | `default` | the same, after `mao config set web.theme '{"mode":"dark","name":"default"}'` | the same                                                      | `Shell run`             |
| `graphemes-dark-phone.png`    | 390×844  | dark   | `default` | the same                                                                      | the same                                                      | `Shell run`             |

Shot with `node verification/src/scratch/main.ts` on a scratch home with the scripted model (no tokens,
`NOTRECODE_VERIFY_DIR=/tmp/maocode-verify-SySS84`, evidence kept in `/tmp/gv1-evidence`), source at commit `5d86b0f1`, one
`up` … one `down` for all four cells.

The two strings the page rendered, read as `textContent` in the same instance (`rendered-text-*.txt`):

- sidebar title, from `Format.titleFrom`: `a`×58 + `…` — the emoji did not fit the 59 units the ellipsis leaves and was
  dropped whole, instead of keeping a lone surrogate;
- tool row, from `Format.summarizeInput` on the `shell_run` input: `printf 'graphemes ok\n' # ` + `a`×47 + `…` — the cut
  stops before the family emoji (11 UTF-16 units) instead of splitting it, and carries one ellipsis.

## What this fixture could not do through `shot` alone

1. `shot` clicks but cannot type, so the first message (`a`×58 + `🦊 tail`, which is what `Format.titleFrom` reads) and
   the follow-up prompt were filled into `#message-draft` by a one-off Playwright script against the same instance. The
   PNGs above come from `shot` afterwards, on the state that script left.
2. A scripted `toolCalls` turn is rejected when a **web** turn drives it — `ModelError: scripted/default produced output
   that does not match the request` — while the same turn from `mao -p` runs. So the tool row was appended from the CLI
   on the same thread (`mao --resume d625d110 -p "run the grapheme fixture" --yes`, with the turns file rewritten to put
   the `shell_run` call first; the web process had already loaded its script in memory). The web's own tool row is
   therefore not shown here, and the web model path for a scripted tool call is reported, not fixed, by this work order.
3. Phone captures are Chromium emulation at 390×844: real-device IME entry of an emoji in the composer is untested here.
