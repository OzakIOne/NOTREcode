# Quality session: the second real web day (redrive of the 2026-12-02 findings)

One person, one subscription account, one small real repository, one served page: the 2026-12-02 findings re-driven on
today's `main` from the same scratch shape, plus the next findings that day surfaced. Ranked worst first. **No product
patch**: each row carries its reproduction, the verbatim output and the cheapest failing-first follow-up.

- **Surface:** web (`mao serve`, the built page, no dev server).
- **Host:** macOS 26.5.1, Node 24.21.0, Playwright 1.65.1 Chromium, headless, one context per state. The required
  `m1-perso` cell.
- **Revision under test:** bundle built from `d8c4c8db55fb` (`node apps/cli/build.ts --no-binaries`, build
  `mx6ei35v-f0b6d78b`), `apps/cli/dist/.source-commit` = `d8c4c8db55fb`. The 2026-12-02 report drove `a64ec0eb50d2`.
- **Account:** one Codex subscription, attached as an isolated profile **copy** (`accounts.add --kind codex --id
  codex-terra --profile-dir <scratch>/profile/codex`, `cp -R ~/.codex`): `accounts status` → `authenticated`
  (`chatgpt`). The live `~/.codex` was never written; no auth file, token, cookie or login URL is printed or captured.
- **Quota gate (the day's hard limit):** four real turns ran earlier in this same scratch day; `accounts quota
  codex-terra` at 18:30 → `"state": "known"`, `Session usedPercent 100`, `Weekly usedPercent 28`, `"exhausted": true`,
  `"reason": "plan spent: Session"`, `exhaustedUntil 2026-12-02T20:00:25Z`. Every later codex turn was refused by the
  app's own gate (verbatim in finding 2), never by a second account or a paid API fallback.
- **Isolation:** scratch home `~/fleet/tmp/qa-web-real-2026-12-03/home`, project
  `…/repo/is-odd` (clone of `https://github.com/jonschlinkert/is-odd` at
  `a80ee0d831a8ee69f1fad5b4673491847975eb26`), disposable bare remote `…/repo/base.git`, owned loopback listener
  `127.0.0.1:57421` (never 7340). The clone's `origin` push URL is `no-push://disabled`; landings go to the clone's own
  `master` and its `scratch` remote (`…/repo/base.git`).
- **Enabled for the day, all in the scratch home:** `agent-runtimes`, `integration-queue` (`batchSize` default),
  `project-checks` (`checks = [install: npm install --no-save, test: npx mocha test.js]`), `cache` **off**,
  `agent-loop.defaultAgent=codex`, `agent-loop.defaultModel=codex/gpt-6.1-terra`, `reviews.mode=human`.
- **Evidence:** redacted screenshots and per-state JSON under `.tmp/quality-web-real-2026-12-03/` (git-ignored), with
  the cell metadata table below.

## The eight re-driven findings

| # | 2026-12-02 finding | Verdict | What today showed (verbatim, trimmed) | Source pin |
| - | ------------------ | ------- | ------------------------------------- | ---------- |
| 1 | A landing whose owner dies holds its target hostage; only the **next boot** settles it | **still open** | W3 enqueued 17:49:57Z, its owner (`mao serve`, pid 73171) `kill -9` at 17:49:57Z while the entry read `running`; W4 enqueued the same second on the same target → `queued`. `mao integrations cancel 0763aff0` → `"note": "cancel requested: the running landing applies it at its next activity boundary"`, row still `running`, W4 still `queued`. `mao ops run runs.recover` → `WARN integration 0763aff0…: run … was not reconciled: OperationDenied: Only the queue that started the run recovers it. Read the run with mao runs get …, or resume it yourself with mao runs resume …` and `"parked": [{"runId": "integration:0763aff0…:1", "hint": "… belongs to /…/repo/is-odd: that project's runtime resumes it"}]`. `mao runs resume integration:0763aff0…:1` → `"state": "cancelled"`, row **still `running`**, W4 **still `queued`**. Restart: at 17:51:49Z W3 settled `cancelled`, at 17:51:58Z W4 `landed` — 109 s of hostage with no owner-side way out | `plugins/integration-queue/src/plugin.ts:771` (`recoverOne` runs only from the boot pump, and returns while the run still reads in-flight), `store.ts:329` (`releaseStale` keeps the claim while any entry on the target is `running`), `store.ts:340` (`requestCancel` only records the request); unchanged since 2026-12-02 |
| 2 | `reviews.mode=human` gates nothing on a subscription runtime | **still open** (codex leg), native control **pass** | codex turn refused before it ran: `ExternalAgentFailure: no codex account can run codex: codex-terra (quota exhausted until 2026-12-02T20:00:25.000Z (plan spent: Session)). Sign the skipped accounts in (accounts.login), enable one (accounts.enable), wait for a reset, or add another account.` — so no review could open on that runtime today; the structural claim re-reads true: `reviews.open` has one caller | `plugins/agent-loop/src/turn.ts:570` is still the only `reviews.open` invocation (no `agent-runtimes` caller). Native control, separately labelled: `review list` → `{"id": "dba6c96d…-r1", "agent": "default", "mode": "human", "status": "pending"}`; the page's `#review-card-slot` painted `Review · default`, Accept → `accepted by local` |
| 3 | The app's approval mode is not enforced through an external CLI; writes happen or are refused by the CLI's own sandbox | **still open** (codex leg), native control **not reached** | the day's guarded-write turn (`…/guarded-probe.txt` and `/tmp/qa-guarded-harmless-2026-12-03.txt`) answered `Both writes were refused. Shell offered no alternative.` with `zsh:1: operation not permitted: …/guarded-probe.txt` and `… operation not permitted: /tmp/qa-guarded-harmless-2026-12-03.txt`; no approval prompt, no hint naming a mode. A native park/approve/resume control needs a tool-calling model, and the only model available without the spent account (`offline/default`) emits no tool calls → **not reached**, never counted as green | no approval row exists in the scratch store (`approvals` table absent; `mcp_standing_approvals` empty): nothing was ever parked. `plugins/agent-runtimes/src/turn.ts:141` still only exposes the CLI's own `approval_policy` |
| 4 | A gate can read `testing` with no child process and needs a restart to reach a receipt | **confirmed fixed** | with `cache` off, entry `71adaf51` reached `"gates": {"gate:4": 8998}` and `landed` inside the live `mao serve` (pid restarted once for finding 1, then no further boot); check `fbda15e3-dca5-45a3-91a9-a967ee14a276` → `"status": "passed"`, `"summary": "2/2 passed"`, exit 0 per check, `"revision": "95425edde1ca…"` | bounded in the same serve process; no restart between enqueue and receipt |
| 5 | A `push` phase that pushed nothing | **still open** | entry `71adaf51` `phases`: `{"queued": 109269, "rebase": 97, "gates": {"gate:4": 8998}, "push": 82}` and row `landed`, target `/…/repo/is-odd#master`; the local base advanced — `git -C repo/is-odd log --oneline -1 master` → `95425ed W4 probe landing` — while the bare remote did not: `git -C repo/base.git for-each-ref` → `refs/heads/master a80ee0d` (the pin) | the phase still names a publish that changed no remote ref; nothing in the row says "landed locally only" |
| 6 | `#model-chip` offers no runtime model id | **partially fixed, one new defect** | the picker now lists the CLI's own catalog: `gpt-6.1-terra / gpt-6.1-sol / gpt-6-astra / gpt-6-sol / gpt-6-luna / gpt-5.6-luna`, each `codex · from the CLI`, **but every one reads `· no account`** while `accounts status` says `authenticated`; the chip itself still reads `codex` with `title="Agent codex, model default"`. The picked-model leg is **not reached** (quota): the day's four real turns stayed on the CLI's own model — `json_extract(output,'$.account')` = `codex-terra`, `exitCode 0`, one `sessionId` `01a2375b-9d6d-7043-b22a-212324c81045`, and that session's rollout records `gpt-6-luna` ×4 | new finding N1 below; `agents.list`/`modelChoices` correlation re-checked |
| 7 | The page offered no workspace/create, snapshot or enqueue | **confirmed fixed** | all three driven from the palette, not the CLI: ⌘K → `Workspaces: Create` (+`thread`, `base=master`) → `{"thread": "bc3f4aa8…", "path": "…/is-odd-threads/thread-bc3f4aa8…", "vcs": "git", "createdAt": 1796234003254}`; a one-line fixture edit, then `Workspaces: Snapshot` → `acdcd91e39574e3abb7343c539b289db6871fcba W5 palette snapshot`; `Integrations: Enqueue` → `ad0dd7c2 queued bc3f4aa8… /…/repo/is-odd#master`, and it `landed` with `phases {"queued":1,"rebase":103,"gates":{"gate:4":8183},"push":94}` and check `399f4188-…` | the palette rows exist and act; snapshot exposure alone no longer needed |
| 8 | A landed entry's check receipt said `trigger: manual` | **confirmed fixed** | `mao checks get fbda15e3-…` → `"trigger": "integration-queue"`, `"by": "service:integrations"`, `"status": "passed"`, `"summary": "2/2 passed"`, `"revision": "95425edde1ca7e24501a6c9434b0323a2856d48c"` — the revision of the landed `W4 probe landing` commit | queue-started runs now name the queue |

## New findings (ranked)

| # | Step | Verbatim (trimmed) | What a user expects | Severity | Cheapest failing-first |
| - | ---- | ------------------ | ------------------- | -------- | ---------------------- |
| N1 | `#model-chip` on a thread with an authenticated (quota-spent) codex account | six `codex · from the CLI` rows, each `· no account`; chip `codex`, `title="Agent codex, model default"` | a row whose account exists but is out of quota says so (`quota spent, resets …`), not `no account`; and the chip names the model that will answer, as it already names the agent | medium | one test asserting the model-row label for an account in `exhausted` state is `out of quota` and not `no account`; `apps/web` model-picker + `agents.list` account join |
| N2 | `mao integrations enqueue <thread>` from a terminal while `mao serve` is already running | entry note: `queued: a one-shot command does not pump the queue, so the landing starts when this installation's long-lived runtime picks it up — start it with mao serve, then follow the entry with mao integrations list.` — the serve was already up on 57421 and left the entry `queued` for 3 min 40 s until the next boot, which landed it | the hint names a step that actually starts it: either the live runtime picks a late enqueue up, or the note says "restart `mao serve`" | medium | a unit test: enqueue through a one-shot boot against a running server and assert the entry starts (or the note names the restart) |
| N3 | The `queued` phase of a landing that waited behind a wedged one | `"phases": {"queued": 109269, …}` — 109 s attributed to `queued`, no note on the row | a row that waited 109 s says what it waited on (a dead landing on its target) | low | assert the waiting entry's note names the blocking entry when the queue is held |

## Stage status

| Stage | Status | Evidence |
| ----- | ------ | -------- |
| Sign-in from the printed link | pass (earlier in this scratch day) | `#login=` link used once from a file; landed on `?panel=p1&view=thread`; the same browser session state re-used today after two `mao serve` restarts, no second sign-in |
| Real account, honest quota gate | pass | `accounts status` → `authenticated` (`chatgpt`); `accounts quota codex-terra` → `Session 100`, `Weekly 28`, `exhausted: true`, `plan spent: Session`; the refusal names `accounts.login` / `accounts.enable` / `wait for a reset` / `add another account` — no silent fallback, no paid API |
| Four real Codex turns (earlier in the day) | pass | runs `ab609bb5`, `2686f74c`, `988818af`, `5c77d0e6`: `agent.external.codex`, `account: codex-terra`, `exitCode 0`, `toolCalls 1/2/0/0`, one CLI session `01a2375b…`, rollout model `gpt-6-luna` ×4 |
| Native review held and accepted | pass (control) | `review list` `pending`, `#review-card-slot` `Review · default`, Accept → `accepted by local` |
| Guarded action parked and approved on a subscription runtime | **not reached** | quota spent before the leg could run; nothing was parked, so nothing was approved (finding 3) |
| Review card on the codex runtime | **not reached** | quota spent; the native control above is labelled separately and does not credit the runtime leg (finding 2) |
| Palette workspace/create → snapshot → enqueue → landed | pass | `bc3f4aa8…` created from the palette, `acdcd91e…` snapshot, `ad0dd7c2` landed with receipt `399f4188-…` (finding 7) |
| Landing after a lost owner, without a restart | **still open** | finding 1's timeline |
| Bounded gate reaches a receipt in the same serve process, `cache` off | pass | finding 4 |
| Check receipt names the queue and the landed revision | pass | finding 8 |
| Reconnect/reload while a turn is live | **not reached** | every available answer settles in under a second: the offline model replies immediately and the codex route is refused before it runs, so no live window existed to reload into (`50-live-*` shots record the attempt: before-reload shows the refusal, after-reload the thread reloads with no error and no lost row) |
| Same thread reopened at 390 | pass | `52-phone-reopen.png`: the same thread, `scrollWidth === clientWidth === 390`, four evidence streams empty |

## Evidence cells

One fixture (thread `f69cbc05…`, the day's four real turns), one boot, headless Chromium, one context per cell:

| Shot | Viewport | Scheme/theme | Action path | Waited on |
| ---- | -------- | ------------ | ----------- | --------- |
| `40-thread-desktop-light.png` | 1280×800 | light (`body rgb(250,250,250)` / `rgb(23,23,23)`) | `?panel=p1&view=thread&thread=f69cbc05…` | `networkidle` + 3 s |
| `40-thread-desktop-dark.png` | 1280×800 | dark (`rgb(20,20,21)` / `rgb(237,237,237)`) | same | same |
| `40-thread-phone-light.png` | 390×844 (emulated, touch) | light | same | same |
| `40-thread-phone-dark.png` | 390×844 | dark | same | same |

Metrics (from `40-cells.json`): phone `#open-sidebar`, `#model-chip`, `#attach`, `#send` all 44 px tall, `#message-draft`
340 × 44, `scrollWidth === clientWidth === 390` in both schemes; desktop `#message-draft` 598 × 36. All four cells:
`console: []`, `pageerror: []`, `requestfailed: []`, `http: []`.

Other states shot: `33-palette-search` (the palette rows for finding 7), `35-model-chip` (N1), `62-review-open` /
`63-review-accepted` (the review control), `50-live-before-reload` / `51-live-after-reload` / `52-phone-reopen`,
`f7-create|snapshot|enqueue-{filled,result}`, `70-codex-quota`. Every one of those page states also reported the four
arrays empty.

True target and refs for the landing evidence: target `/…/repo/is-odd#master`; local base `95425ed W4 probe landing`;
bare remote `refs/heads/master a80ee0d` (unchanged, the clone pin); receipt `fbda15e3-…` (`trigger:
integration-queue`, revision `95425edde1ca…`).

## What worked (do not regress)

- **The quota gate is honest and actionable**: one refused turn, one sentence naming the account, the window, the reset
  instant and four recoveries; no second account, no paid API, no silent offline answer when an account is configured.
- **The palette now carries the workspace and landing actions** (`Workspaces: Create|Snapshot`, `Integrations:
  Enqueue|Cancel`, `Workspaces: Status|Diff|Integrate`), and each one really runs: the workspace, the snapshot commit and
  the landed entry in finding 7 were all produced from ⌘K.
- **A bounded gate reaches its receipt in the live server with the shared cache off**: 9 s, `2/2 passed`, revision tied
  to the landed commit.
- **The check receipt names who started it**: `trigger: integration-queue`, `by: service:integrations`.
- **The review seam works on the native loop**: `reviews.mode=human` parks the turn, the card paints in the thread, and
  a human Accept resumes and completes it (`accepted by local`).
- **The phone pass holds** at 390 with 44 px targets, no horizontal overflow, and a real dark token set.
- **Zero page errors**: five browser states, ten shots, `console`, `pageerror`, `requestfailed` and `http` empty in every
  one, across two `mao serve` restarts and one mid-thread reload.

## Limits

- **One host, one browser, headless Chromium: no real phone.** IME, the software keyboard over the composer, finger
  hit-testing and pull-to-refresh at 390 are **unverified**, not passed. 390 is an emulated viewport (`isMobile`,
  `hasTouch`).
- **One account, and its 5-hour session window was spent when the day reached the runtime legs.** Findings 2, 3 and 6's
  picked-model leg are `not reached` for that reason; the four real turns they rest on ran earlier in the same scratch
  day and are cited from the store and the CLI's own rollout, not re-run. No second account was switched in and no paid
  API fallback was used, as the order requires.
- **The codex CLI ran with its own sandbox**: `approval_policy: never`, `sandbox_policy: workspace-write` come from the
  copied profile, so the app never sees a park candidate (finding 3).
- **The machine-wide `caveman` skill still leaks into codex answers** (`OUGABOUGA` opens them) because the copied
  profile reads this Mac's `~/.agents`; faithful to "the official CLI on its own profile", not filed as a defect.
- **Reload/reconnect while a turn is live is not proven**: nothing stayed live for a second today.
- **Finding 1's wedge was produced by killing the server, not a terminal owner**: on this pin a one-shot `mao
  integrations enqueue` no longer pumps the queue at all (N2), so the only owner a person can lose is the server itself.
- **The scratch base is a clone with its real upstream push disabled**; publication was checked against a disposable
  bare remote, which is what finding 5 needs, but nothing here says what a GitHub forge would do.

## Cleanup

`tmux kill-session -t qa-web`, then `rm -rf ~/fleet/tmp/qa-web-real-2026-12-03` — the copied `~/.codex` profile, the
scratch home, the project, the thread workspaces and the disposable bare remote are gone, so the profile copy this day
needed leaves nothing behind on this host; `lsof -nP -iTCP:57421 -sTCP:LISTEN` is empty afterwards.
`~/.maocode` and the live `:7340` server were never touched (`pgrep -af 'mao.mjs serve'` lists neither). No credential
was captured: the only provider text in the evidence is the account id, the quota sentence and the CLI's model ids.
