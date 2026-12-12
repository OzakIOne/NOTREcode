# Quality session — CLI + web on this Mac (r105-qs)

A real-user day on `main@origin` `84acee08cbc6`, built once as the bundled CLI (`node apps/cli/build.ts --no-binaries` →
`apps/cli/dist/mao.mjs`, source commit `84acee08cbc6`). The question: **can maocode be used as a daily driver now?**

- **Host**: this Mac (M4), macOS, Node 24.11.1. Surface: CLI and web, same day, same repo.
- **Isolation**: every CLI call ran with `NOTRECODE_HOME=<ws>/.tmp/qa-r105/home`, `HOME=<ws>/.tmp/qa-r105/user`, a scratch
  project in `.tmp/qa-r105/proj`; the web side ran on the scratch runner (`node verification/src/scratch/main.ts up`,
  `--port 0`, evidence in `.tmp/qa-r105/web-evidence`). `~/.maocode` was never read or written, `:7340` was never
  contacted, and every process this session started is stopped by PID (see Clean up).
- **Model**: a few real DeepSeek 4.1 Flash turns through `opencode-go/deepseek-v4.1-flash` (API account
  `opencode-go_mathias`, `secret:OPENCODE_GO_MATHIAS` resolved from this machine's secret store — never printed), well
  under the $0.50 cap (≈18 short turns + 3 long-ish answers). The web instance used the scripted model, as the scratch
  runner seals it.

## Verdict

**Daily-driver ready: NO — not yet.** One blocker sits on the default path: with approvals on (`ask`, the default),
an agent that reads a file and then edits it is refused `FileNotRead` (`never-read`), so the core "read, understand,
change" loop dead-ends and the user must discover `--permission-mode auto-edit` or `fs.applyPatch` on their own.
Add-account onboarding also fails once with a wrong "secret is not set" message before it works. Everything else in a
normal day — first run, setup checklist, real turns, tool gating, interrupt + resume, attach, a `mao serve` restart
mid-turn, plugin install/enable/disable, the web shell at 1280 and 390 in light and dark, Setup, Settings, palette,
notifications — worked, and the everyday actions are fast (0.1–2.7 s CLI, 0.19–0.5 s web).

## Blockers

| #   | Step                                                                                                           | What happened (verbatim, trimmed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | What a user expects                                             | Severity | Status |
| --- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | -------- | ------ |
| B1  | `mao chat new "Read src/area.ts and remove the +1 …"` (default `ask` mode), then `mao runs approve <id> --yes` | Turn parks the edit, approve it, and the approved call fails: `"output":{"_tag":"OperationFailed","operationId":"fs.edit","error":{"_tag":"FileNotRead","path":"src/area.ts","reason":"never-read","hint":"Read src/area.ts with fs.read first…"` — after the agent had read it (message 2, `fs.read` result present) and re-read it (message 6). Reproduced twice (`src/math.ts` thread `1cdfaa91`, `src/area.ts` thread `743fed4a`); `fs.applyPatch` then edited the same file fine, and `--permission-mode auto-edit` edited first try. | An edit after a read just works; `ask` asks once, then applies. | blocker  | open   |

## High

| #   | Step                                                                                                                        | What happened (verbatim, trimmed)                                                                                                                                                                                                                                                                                                                                                                           | What a user expects                                 | Severity                | Status                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | `mao accounts add --kind api --provider opencode-go --secret secret:OPENCODE_GO_MATHIAS`, export the variable, `mao -p "…"` | First turn: `error: no usable opencode-go account: opencode-go_mathias (signed out: secret:OPENCODE_GO_MATHIAS is not stored in any backend and NOTRECODE_SECRET_OPENCODE_GO_MATHIAS is not set)` — the variable **was** set in that same shell (`accounts status` then reported `"state": "authenticated", "detail": "secret:OPENCODE_GO_MATHIAS resolves"`), and the next identical turn completed (`4`). | Add an account, export its key, first turn answers. | high                    | open                                                                                                                                                                                                                |
| H2  | The Work panel on a fresh install                                                                                           | `mao plugins list` → `○ workstream builtin - disabled`; the web rail menu ("Add to the rail") lists 26 panels and has no **Work**; the command palette says `Actions                                                                                                                                                                                                                                        | Work in the folder                                  | Work in a new workspace | Open Workspaces`and offers no Work panel.`mao plugins enable workstream` succeeds (`generation 3: +workstream`), yet a reloaded page still shows no Work entry — the running web app did not pick up the new panel. | The panel landed yesterday is visible or one obvious action away. | high | open |

## Medium

| #   | Step                                                                                 | What happened (verbatim, trimmed)                                                                                                                                                                                                                  | What a user expects                                             | Severity | Status |
| --- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------- | ------ |
| M1  | `mao sessions search "math.ts"` on a home with five threads                          | `no sessions matched. `mao sessions sources` shows what is indexed.` — `maocode enabled 0 sessions never indexed`. After `mao sessions index` (`scanned 12 · indexed 12`, 1.4 s) the same search finds `maocode:1cdfaa91… fix add in src/math.ts`. | Search my own threads; the empty state names the index command. | medium   | open   |
| M2  | The hint a parked turn prints: `approve this parked call with mao runs approve <id>` | Running that exact command on a pipe: `error: run 0efa0a58 waits for approval (fs.edit for default in …), but nobody can be asked on a pipe` + `hint: … pass --yes`. The second hint is right; the first one, the one the user copies, dead-ends.  | The printed command works, or already carries `--yes`.          | medium   | open   |
| M3  | `mao doctor` on this Mac                                                             | `✗ tools pnpm 12.0.0 is below 12.23.0` → exit 1, so the first diagnostic a new user runs is red. The message does name the fix (corepack / brew / self-update), but the check reads the first `pnpm` on `PATH`, not the project's pinned one.      | Doctor is green on a machine whose project toolchain is fine.   | medium   | open   |

## Low

| #   | Step                                           | What happened (verbatim, trimmed)                                                                                                                                                                                                                    | What a user expects                            | Severity | Status |
| --- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------- | ------ |
| L1  | `mao threads interrupt <thread> --reason …`    | Prints `interrupted run 4973bfa9…: running`, then the turn prints `[run cancelled]` and `runs list` shows `cancelled`.                                                                                                                               | The acknowledgement says cancelled/stopping.   | low      | open   |
| L2  | `mao secrets list`                             | `error: Unknown subcommand "list" for "mao secrets"` even though `mao secrets` (bare) lists them and `secrets.list` exists as an operation.                                                                                                          | The group accepts its documented subcommand.   | low      | open   |
| L3  | Web first visit with no project and no account | The new-thread page is blank: `No folder`, `In the folder`, `This machine`, no pointer to `?setup`. (A real first visit opens `?setup` by default; this scratch instance sets `NOTRECODE_WEB_SETUP_OPENS=never`, so treat it as a soft observation.) | The empty page names the one next step.        | low      | open   |
| L4  | Phone thread header at 390×844                 | A bare `s` participant button sits between the sidebar toggle and the people button, and the composer's model label truncates to `scripte…` (`scripted/default`). Tap targets are fine (44 px).                                                      | Header icons read as actions, labels readable. | low      | open   |

## Timings (everyday actions, this Mac)

One process per CLI command (kernel + SQLite boot included); web timings from the dev server on `--port 0`, warm.
Three runs where the action is cheap; noted when a number is a single run.

| Action                                                       | Wall                          |
| ------------------------------------------------------------ | ----------------------------- |
| `mao --help`                                                 | 0.14 s (0.38 s first)         |
| `mao status`                                                 | 2.70 s (4.92 s first)         |
| `mao threads list`                                           | 0.38–2.44 s                   |
| `mao inbox`                                                  | 1.38 s                        |
| `mao setup` (piped, incomplete → exit 1)                     | 3.31 s                        |
| `mao trust`                                                  | 3.42 s                        |
| `mao accounts add`                                           | 2.10 s                        |
| `mao doctor`                                                 | 3.78 s                        |
| `mao threads new "…"`                                        | 1.25 s                        |
| `mao -p "<prompt>"` (real model, 3 runs)                     | 2.36 / 4.49 / 5.17 s          |
| `mao chat` with 2 tool calls, parked for approval            | 6.13 s                        |
| `mao runs approve <id> --yes` (includes the next model step) | 8.71 s                        |
| `mao chat --attach README.md`                                | 2.48 s                        |
| `mao threads interrupt` then resume with a follow-up message | 9.05 s for the follow-up turn |
| `mao sessions index` (12 sessions)                           | 1.44 s                        |
| web: send first message → reply visible (scripted)           | 0.34 s                        |
| web: open a thread (warm)                                    | 0.50 s                        |
| web: command palette open                                    | 0.25 s                        |
| web: Settings open                                           | 0.19 s                        |
| web: switch thread (sidebar row)                             | 0.24 s                        |
| web: `mao serve` restart mid-turn, successor re-attaches     | ~4 s, turn completes          |

Cold `mao status` and first `threads list` pay the kernel boot (~2.5 s); `--help` skips it. The web numbers are a Vite
dev server, not the production bundle: treat them as an upper bound for the shell.

## Checked and NOT a problem

1. **Dark mode** inverts the user bubble and the surface (median bubble pixel 235,233,231 light → 41,38,35 dark on the
   desktop shot), so the bubble is not stuck on the light token. No contrast bug found in the thread timeline, composer
   or Settings.
2. **Phone touch targets** at 390×844: composer `356×44`, Menu `44×44`, Send `44×44` — at the 44 px bar.
3. **`mao serve` on a project with no `.maocode`**: no warning, `GET /` → 200, `GET /nobody-built-this` → 404.
4. **Plugin lifecycle** on an untrusted home: install `docs/guide/hello-plugin` → `installed hello 1.0.0 (sha256-…)`,
   disable → `-hello`, enable → `+hello`, `mao plugins info hello` → id, status, source, integrity, operations.
5. **First-run pointers**: `mao status` opens with `! needs an account — nothing answers yet: run mao accounts adopt, or
   mao setup to add one`; `mao setup` piped exits 1 listing the three blocking steps with a `next:` command each
   (`mao trust`, `mao accounts adopt`, `mao config set approvals.mode ask`) and the hint names the walkthrough.
6. **Web first message with no model account**: answered (scripted fallback on the scratch instance), no
   `AgentModelMissing`.
7. **Interrupt then resume**: `mao threads interrupt` cancelled the run cleanly, the turn printed `[run cancelled]` with
   the reason, and a following message completed.
8. **Keeper**: `mao serve --port 0`, a `--remote` turn running, `SIGTERM` the server at 4 s, start a successor on the same
   port → the CLI turn kept streaming, `run 81167731…: completed`, exit 0. The old server drained by itself.
9. **Notifications panel**, **Settings** (83 sections, searchable), **command palette** (Everything/Threads/Messages,
   prefixes, keyboard legend) all render and respond in both schemes.

## What worked (do not regress)

End-to-end flows driven today: `--help` tiers and groups; `setup` checklist; `trust`; `accounts add` (API key as
`secret:ALIAS`); `threads new` / `list`; `chat` with streaming tool rows; the per-call approval diff (path, old → new,
mode); `runs approve`; `runs timeline`; `threads messages` (structured parts); `threads interrupt` + resume; `--attach`;
`plugins install/disable/enable/info`; `serve` (login link, 404 on unknown path); the keeper handover; `config set`;
`sessions index` + `sessions search`; web Setup (`1 of 9`, skip, Finish later), first message, tool-free thread,
palette, Settings, notifications drawer, phone drawer, light and dark at 1280 and 390; and a failed run that surfaces in
`mao inbox` with a `→ mao runs show …` recovery line.

## Limits

1. The web instance ran the **scripted** model (the scratch runner seals provider keys), so no real-model web turn; the
   CLI carries the real-model evidence.
2. Web screenshots are Playwright Chromium at 1280×800 and 390×844, not a physical phone: IME, soft-keyboard overlap and
   gestures are gaps, not passes.
3. The Work panel was never captured rendering: `workstream` is off by default and enabling it in the running app did not
   register the panel, so its own quality is unverified — a later session that enables it (or restarts the server) should
   shoot it.
4. Vite dev-server numbers, not a production bundle; one `mao serve` restart, one host.
5. A third of the approval/read evidence is `as far as I could trace it`: `read-ledger.ts` keys receipts per thread, and
   the refusal only appears once a call has been parked and approved — a failing-first test belongs at the agent-tool
   boundary (read, park, approve, edit) rather than in `plugins/tools-core/test/fs.test.ts`, which drives read then edit
   in one invocation.

## Cheapest five fixes that change the verdict

| #   | Fix                                                                                                                                                                                                 | Where                                                                      | Failing-first test                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | Keep read receipts across a parked approval (B1): re-seed the ledger from the thread's committed reads when a run resumes, or key receipts by the run's thread id rather than the invocation owner. | `plugins/tools-core/src/read-ledger.ts`, agent-loop resume path            | read → park for approval → approve → `fs.edit` succeeds; red before, green after             |
| 2   | On "secret not set", re-probe the account's auth (or refresh status when the reference resolves) instead of refusing the turn (H1).                                                                 | `plugins/ai-accounts/src` routing/selection                                | add api account with the variable exported → first turn completes                            |
| 3   | Make the parked-turn hint print the command that works on a pipe: add `--yes` when stdin is not a TTY (M2).                                                                                         | agent-loop / CLI approval hint + `apps/cli/test/render-parity`             | copy the printed hint into a pipe → approval recorded                                        |
| 4   | Make Work reachable (H2): enable `workstream` by default (a panel spends nothing), add an "Open Work" palette action, and surface panels from a plugin enabled in a running app (or say "restart"). | `plugins/workstream/src/plugin.ts`, web shell rail/palette, plugin-manager | fresh home → "Open Work" in the palette/rail; enable → panel appears without a manual reboot |
| 5   | Make search self-serve (M1): empty state names `mao sessions index`, and index `maocode` threads on creation or first search.                                                                       | `plugins/sessions` search + hint                                           | fresh home with one thread → `mao sessions search "<title word>"` finds it                   |

M3 (doctor/pnpm), L1 (interrupt wording) and L2 (`secrets list`) are one-line follow-ups, not verdict changers.

## Evidence

Screenshots and transcripts stay in the session workspace (gitignored): `.tmp/qa-r105/shots/` —
`01-first-run-desktop`, `02-first-message-desktop`, `03-notifications-desktop`, `04-settings-desktop`,
`05-palette-desktop`, `07-palette-work-desktop`, `10-phone-home`, `11-phone-thread`, `13-thread-dark-desktop`,
`14-thread-dark-phone`, `15-phone-menu`, `16-setup-desktop`, `17-setup-phone`; transcripts in `.tmp/qa-r105/logs/`
(`14-turn.err` H1, `18-approve.txt` M2, `20-messages.json` B1, `25–30-serve*.log` keeper, `34-repro-approval.txt`).
`~/.maocode` untouched; `:7340` never contacted.
