# Budgets: held runs and their resume, captures

Settings › Budgets (`apps/web/src/web/views/budgets-component.ts`) on the real app: one budget holding two runs, the
per-run Resume, the budget-wide "Resume all held by this budget", the confirm each opens, and what a resume says inline
once it ran. Four cells per state: desktop light, phone light, desktop dark, phone dark.

| File                                       | Viewport | Scheme | Seed                       | Actions                                                                       | Settled on (`--expect`)          |
| ------------------------------------------ | -------- | ------ | -------------------------- | ----------------------------------------------------------------------------- | -------------------------------- |
| `desktop-light-01-held.png`                | 1280×800 | light  | `tiny-tokens`, 2 held runs | `--at '/?settings=budgets'`                                                   | `Resume all held by this budget` |
| `desktop-light-02-confirm.png`             | 1280×800 | light  | the same                   | the same, then `--click 'Resume all held by this budget'`                     | `Resume 2 held runs?`            |
| `desktop-light-03-one-run.png`             | 1280×800 | light  | the same                   | the same, then `--select '#resume-run-c2cf642f-65f7-4049-ba7a-856f44f8d4b3'`  | `Resume run c2cf642f-…?`         |
| `desktop-light-04-resumed.png`             | 1280×800 | light  | a second pair of held runs | the same, `--click 'Resume all held by this budget'`, `--click 'Resume'`      | `resumed:`                       |
| `phone-light-01-held.png`                  | 390×844  | light  | as 01                      | `--at '/?settings=budgets'`, `--click 'Budgets'`                              | `Resume all held by this budget` |
| `phone-light-02-confirm.png`               | 390×844  | light  | as 01                      | as 02, after `--click 'Budgets'`                                              | `Resume 2 held runs?`            |
| `phone-light-03-one-run.png`               | 390×844  | light  | as 01                      | as 03, after `--click 'Budgets'`                                              | `Resume run c2cf642f-…?`         |
| `phone-light-04-resumed.png`               | 390×844  | light  | as 04                      | as 04, after `--click 'Budgets'`                                              | `resumed:`                       |
| `desktop-dark-0*.png`, `phone-dark-0*.png` | as above | dark   | as above                   | the same, after `mao config set web.theme '{"mode":"dark","name":"default"}'` | as above                         |

Shot with `node verification/src/scratch/main.ts` (`up`, `mao`, `shot`, `down`) on a scratch home with the scripted
model (no tokens, `NOTRECODE_VERIFY_DIR=/private/var/folders/…T/maocode-verify-h8riLR`, evidence kept in
`/tmp/gx15-budgets/evidence`), one `up` … one `down` for every cell, code at commit `7046ede4`.

## The fixture

The instance writes it through the operations, not through the page:

1. `mao config set budgets.enabled true` — defining a budget is the opt-in.
2. `mao budgets set tiny-tokens --scope installation --metric tokens --window day --limit 1 --on-exceed ask` — one token
   a day, held for a person.
3. `mao -- -p '<text>'` twice — each scripted turn's model call needs about 10 458 tokens, so `budgets.check` refuses it
   with the run attributed, and `budgets.status` lists that run as `refused`.
4. `mao budgets status` shows the two runs under `needs you`; the panel draws the same rows from the same operation.

Cell 04 needs a second pair: cells 01–03 leave the first pair held, and the run that 04 resumes is the one it continued,
so the two resumed ids in 04 are **not** the ids in 01–03. Ids move, the layout does not.

## What the frames say

1. A held run is a card of its own under its budget, with its mode (`refused`) and the engine's reason on one line; the
   card's button is `Retry`, because a refused run retries the call that was refused. The whole of the reason stays on
   `title` and in the DOM.
2. Both resume controls ask first, and the question names the budget and its spend: `Resume 2 held runs? tiny-tokens is
   ok: 0 tokens of 1 tokens (day). Their next call is checked again.` Nothing is invoked before that press — proven by
   `plugins/budgets/test/budgets-resume-ui.effect.test.ts`, which asserts `expectNone()` between the two presses.
3. Once it runs, the answer is inline under the row (`2 resumed: 985056c2-…, 3c0e9328-…`) and the held cards are gone.
4. At 390 px every card is one column, its button a 44 px target, and the confirm stacks under the run it asks about.

## Gaps

1. The confirm's Resume was pressed in the browser; the Cancel path and "nothing is invoked before the confirm" are
   proven by the effect test, not by a capture (`shot` cannot assert absence).
2. `--select '#open-settings'` then `--role tab:Budgets` reaches Settings by clicking; it lost the hydration race on this
   instance, so every cell opens Settings through the typed URL state (`--at '/?settings=budgets'`) instead. On a phone
   the section list still needs one `--click 'Budgets'`.
3. No browser test drives this panel: the evidence here is the four cells plus `plugins/budgets/test/budgets-resume-ui.effect.test.ts`.
