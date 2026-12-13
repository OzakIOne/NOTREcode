# Setup, second pass (owner round 37, 2026-12-06)

The owner found "the model new threads start with" weird. The council (GPT 6.2 Sol, DeepSeek Flash; answers asked
without our version) agreed 2/2. The lead took five decisions; this note says where each came from and what was built.

## References

| Need                      | Best at it                                                                                | What we took                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| No abstract default model | Claude Code, Codex CLI _(recall)_: a signed-in CLI just answers on its own default        | No model step. With nothing configured, a turn starts on the first signed-in subscription's CLI default |
| Model choice later        | DSH model picker, Raycast AI _(recall)_: models grouped under the account and how it pays | The composer picker groups rows by account: "Work, Perso · Claude Code subscription", "· API key"       |
| A first real result       | Stripe "make a test request", Linear's first issue _(recall)_; council Sol and Flash      | Explain this repo: a plan-mode thread in the picked folder, on the account the person picks             |
| Resumable onboarding      | Vercel and Stripe checklists that keep progress server-side _(recall)_; council Flash     | `onboarding.place`: Finish later everywhere, the next visit (web or `notre setup`) opens there          |
| A receipt                 | ChatGPT and Claude's model line under an answer _(recall)_; council Sol                   | One line under a thread's first answer: machine · account · model, from the run                         |
| Theme previews            | macOS wallpaper picker, Raycast theme store _(recall)_: the picture itself                | Each card draws the theme's own still decoration; moving ones carry an Animated mark                    |

Council answers, verbatim, are in the lead's scratchpad seats (`setup-sol.out`, `setup-flash.out`); the first-run
note is [setup-first-run-r37-2026-12-06.md](setup-first-run-r37-2026-12-06.md).

## What was built (one system: web, `notre setup`, the TUI's `/setup` walk the same steps)

1. `harness/default-model` and `agents.setDefault` are gone. `agent-loop` routes an unnamed turn to `models.recommend`'s
   first subscription agent when neither `agent-loop.defaultAgent` nor `agent-loop.defaultModel` is set.
2. `agents.list { includeModels }` / `agent.external.models` answer recorded catalogs and start no CLI; `readModels` /
   `read: true` starts the stale profiles (AI accounts, the TUI, the REPL's `/model`).
3. `harness/first-thread` is now Explain this repo (`onboarding.explainRepo`): `notre onboarding explain-repo [--route]`.
   `--yes` leaves it (it spends tokens).
4. `onboarding.place` + `onboarding.status.resume`; `accounts.refresh` re-checks stale logins on return.
5. `ModelChange.via { machine, account }` on the first answer, from the native loop and the CLI runtimes.
6. `theme-card-view.ts` + `<notre-theme-preview>`, shared by Settings › Appearance and the setup theme screen.

Screenshots: `apps/web/artifacts/setup-page/setup-*-0{2,6}-*.png`, `apps/web/artifacts/themes/theme-cards-*.png`,
`apps/web/artifacts/threads/first-answer-receipt-*.png`, `apps/web/artifacts/accounts-r37/picker-groups-*.png`
(`apps/web/test/setup-r37.system.test.ts`).

## Gaps left

1. The TUI and `notre threads show` keep their "Model x" line: a receipt naming the machine would make their snapshots
   depend on the host name. _(unverified whether the owner wants it there)_
2. The picker shows a CLI's models only after an explicit read (AI accounts); a fresh server lists each CLI's
   "Default model" alone until then.
3. The Explain this repo prompt is fixed English; a project's language is not read.
