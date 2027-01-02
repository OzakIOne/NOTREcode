---
work: plan
id: wsdtqs01
workstream: rcjhw814
short: Leadtools
audience: internal
---
# Lead-tools: what should live in the repo

Status: `OPEN` — S1 done; the repo's `land-line.sh` became `landq.sh stage`
([instructions](../../tooling/land-line/README.md)). 2026-12-21: the private wrapper stages through `landq.sh stage` and
waits on its seq; the runner and after-land probes look for the staging process; the deployer's probe was already gone.
The 52 retired lead files are deleted, with no archive kept (owner's call). 2026-12-21: S2 rules in `AGENTS.md` (Delegation and recovery 5–8) and `fleet-machine-change`; S3
`docs/incidents/README.md`, the quality-report rule (Plans 8) and the two 12-12 reports moved; S4 and S5 were already
on main. 2026-12-22: S6 — a stale `packed-refs.lock` is the `git-lock` leftovers kind (removed only on a person's
confirm) and a `git-lock` row in `notre doctor`; the lander's untracked package dirs were already repaired by
`tooling/land-queue/land-git.sh`. What still drives something from outside the repository is
listed in [unversioned-scripts](unversioned-scripts.md). Resume here: S7 lives in [integration-queue-step2](integration-queue-step2.md), S8 follows it.

`lead-tools` (plus `landq.sh` beside it) is the web-ux lead's private toolkit: ~30
scripts, the helper rules and a pile of reports. Most of it already has a versioned home; what is left is drift. Three
copies of the same resolver (`tooling/land-line/` and lead-tools), two landing queues (`tooling/land-queue/landq.sh` 38 KB
against the lead's 57 KB), a pre-queue precheck implemented twice, and doc habits (QA, recap, incidents, council answers)
with no repo home at all. Each drifted copy is a rule nobody can find and a fix applied in the wrong place.

Rule for every slice: nothing enters the repo that names a host, a home path or a personal account. Machines, paths, ssh
aliases and queue folders come from config (`tooling/fleet-lead/config.ts` is the precedent: "Nothing in this directory
names a machine or a personal path"), accounts from the installation's `ai-accounts`.

## Mapping

| Item (lead-tools) | What it does | Repo already has | Target |
| --- | --- | --- | --- |
| `qadd.sh`, `qadd.ts`, `qadd-head.sh` | only writer of `land-queue.txt`: refusals (unknown id, wip, conflict, already queued) + head insert | `plugins/integration-queue` `landing.enqueue` delegates to the configured `qadd.sh` (`plugins/integration-queue/src/landing.ts:147`), precheck in `tooling/land-queue/precheck.sh` | plugin operation: `landing.enqueue` owns refusals and precheck (step 2); `qadd.sh` becomes a thin wrapper, then dies |
| `precheck-line.ts` | fast pre-queue fmt/regen/map/lint:changed on a shard host | `tooling/land-queue/precheck.sh`, `plugins/project-checks` `checks.select` | repo tooling: precheck is the only copy; delete the `.ts` |
| `land-runner.sh` | one consumer; pops, batches, hands to the lander; bisects a red stack | `tooling/fleet-lead/land-runner.ts` (`landBatches`, `bisectLanding`), `tooling/land-queue/landq.sh run` | repo tooling already, then step 2: the plugin's pump owns the consumer; the lead's script retires with `landq.sh` |
| `land-line.sh`, `land.sh`, `land-after.sh` | rebase line, resolve, push, hand to lander; `land.sh` pins paths/`LAND_LINE_AFTER_LAND`; `land-after.sh` waits for idle | `tooling/land-line/land-line.sh` (versioned, same job) | `land-line.sh` → repo tooling only. `land.sh` stays personal (paths, ssh, `notre-live`). `land-after.sh` → `landing.enqueue { whenIdle }` |
| `classify.sh`, `resolve.sh`, `merge-tool.ts` | conflict policy per path; resolve one file; jj merge driver | `tooling/land-line/` has the renamed feature map and scripted jj flags; merge driver identical | delete the lead's copies; the repo's are the ones `tooling/land-queue/land-git.sh` deploys (`tooling/land-queue/land-git.sh:541`) |
| `stamps-resolve.py`, `stamps-split.py` | resolve the old flat capture-stamps file | stamps are per group now; `proofs:generate`, `tooling/capture-freshness` | delete: obsolete, nothing to port |
| `deploy-lander.sh`, `deploy-lander.ts` | put main's `tooling/land-queue/land-git.sh` on every lander, `--when-idle`, `--drift` | `tooling/land-queue/setup-lander.sh` (first install only), no deploy/drift check | repo tooling: `tooling/land-queue/deploy-lander.ts`, hosts from config; `fleet-machine-change` skill points at it |
| `lock-reaper.sh` | drop a stale `.git/packed-refs.lock` | nothing (`plugins/doctor`-style repair absent) | repo tooling: a `notre doctor` repair op or `plugins/project-checks` guard; repo root from `jj workspace root`, never a literal path |
| `mem-guard.sh` | kill a >3 GB local tsc/tsrs/vitest on the 24 GB Mac | rule already in `AGENTS.md:109` (batches go remote) | stays personal: host policy, no repo code |
| `clean-stale-pkgdirs.sh` | remove untracked package dirs in a lander clone | `plugins/disk`, `plugins/leftovers` (owner-aware cleanup), `tooling/land-queue/setup-lander.sh` | plugin: a `leftovers`/`disk` action over ssh, or fold into the lander setup; not a shell loop |
| `night-shutdown.sh` | stop the runner/consumer/mem-guard at 04:30, log to `queue.md` | `integration-queue.paused` setting and `runs.cancel` | stays personal (schedule); the durable part is "a stop is a setting, not a kill" |
| `remote-test.sh` (briefs) | run typecheck/tests on a fleet host or eve under slots and nice | `tooling/test-remote` + `node --run test:remote` (`AGENTS.md:109`, `tooling/test-remote/README.md`) | delete the lead's copy: ssh targets live in `.notrecode/test-workers.json` |
| `flash-seat.sh`, `council-round.sh` | Flash seat via opencode-go; round manifest and median through `council:check` | `.agents/skills/ask-council`, `blind-council`, `tooling/council/main.ts` (`council:check`) | skill references: seats/providers/manifest in the skills; the median check stays repo tooling; accounts (`opencode-go-maxwell/alan`) stay personal |
| `briefs/00-rules.md` | helper rules 1–32: workspaces, jj, remote batches, accounts, cleanup | `AGENTS.md`, `.agents/skills/plan-and-delegate` (+ `references/landing-checklist.md`), `verify-notrecode` | split: general rules → `AGENTS.md`/skills; accounts and this fleet's names → stay in `briefs/` |
| `queue.md`, `recap-*.md` | lead's queue log; work recaps | `.agents/skills/work-recap`, `plugins/workstream` (`workstream.board`) | recaps → skill output following the `changelog` skill; the queue log stays personal |
| `daily-driver-checklist-*.md`, `qs-*.md` | audits of main; quality-session reports | `.agents/skills/quality-session`, `verification/quality/` | `verification/quality/<date>-<surface>.md`, rows that need fixing → `plans/17-verification-debt.md` |
| `answers-*.md`, `council/` | council and outside-read answers | `ask-council`, `blind-council`, `research/` | the answers worth keeping → `research/<topic>-<date>.md`; the rest stays personal |
| `incidents/` | postmortems of stuck runs | `plans/17-verification-debt.md`, no incidents home | `docs/incidents/<date>-<slug>.md`, one template; `AGENTS.md` says where a postmortem goes |
| `executors.txt`, `executor-common.txt` | thread ids of executor threads; brief header | `plugins/delegation`, `plugins/workstream`, skill `plan-and-delegate/references/executor-brief.md` | skill/brief template; the id list stays personal |
| hand-written SQL over `runs`, `messages` and `agent_mail` | which subagents still run, what they wait on, who has unread mail | `agent.children` answered run states only | `DECIDED` 2026-12-23: `agent.children { live: true }`, with `agent-mail` adding the unread count from its own plugin; ordered by the longest without a step, no "stuck" threshold because a long wait can be normal |
| the supervisor's repeated round of queue, history, `uptime`, `df`, accounts and children reads | what changed since the last round | one operation per source, none compares with the last read, and nothing exposed main's red record | `DECIDED` 2026-12-24: `catchUp.installation` in the catch-up plugin (it already owns "since I last looked") reads the existing operations by id and stores nothing; `landing.main` exposes the queue's own record. A change is a level, not a number, so load noise is not news; a source that is slow or down is unknown, never unchanged |

Duplicates worth deleting before anything else: `classify.sh`/`resolve.sh`/`merge-tool.ts` (repo owns them),
`stamps-*.py` (obsolete), `remote-test.sh` (repo owns it), and a dozen `.bak-*` of `land-line.sh`/`land-queue.txt`.

## Slices, smallest first

S1 — **one landing script and its three siblings.** `DECIDED`: use `tooling/land-line/` as a unit. The private
`land.sh` still calls its sibling and the runner and deployer probe that path. Switch those first; only then retire
`land-line.sh`, `classify.sh`, `resolve.sh` and `merge-tool.ts` outside the repo. Keep a personal README pointing at
this mapping. The repo script now retries transient tip reads and leaves regeneration to the lander; the split tree
no longer dispatches a conflict to a private Python script. Remote test cutover belongs to S4.

S2 — **rules that are general, into `AGENTS.md` and skills.** From `briefs/00-rules.md`: paths from config or an explicit
env var (rule 9); the workspace's own `node_modules` for a batch (rule 26); cleanup only from a named allow-list (rule 25);
never kill a running landing (rule 13); the queue's writer is `qadd` and nobody edits the file (rules 30–32). Accounts,
seat names and this fleet's hostnames (rules 16–18, 29) stay in `briefs/`. Landing and integrator lessons go to
`.agents/skills/plan-and-delegate/references/landing-checklist.md`, fleet ops to `fleet-machine-change`.

S3 — **doc homes.** Add `docs/incidents/README.md` (template + when to write one) and say in `AGENTS.md` that a
quality-session report lands in `verification/quality/` and its open findings in `plans/17`. Move the two most recent
`qs-`/`recap-` reports as the first examples; nothing older moves (history keeps it).

S4 — **`AGENTS.md:109` pointer fixes.** `remote-test.sh`, the "no typecheck or test batch on this Mac" rule and the
`.notrecode/test-workers.json` path already exist in the repo; retire the lead copy and fix any `AGENTS.md` wording that
still describes the script.

S5 — **repo tooling: deploy and drift.** Port `deploy-lander.ts` to `tooling/land-queue/deploy-lander.ts` with hosts from
`landq.conf`/config and the source read from `main@origin`; `--drift` feeds `landq.sh landers`. Tests: a sorted host list
with one unreachable and one busy host, a broken script refused before any host is touched. This closes the real gap the
lead's copy papers over: a lander on an older `tooling/land-queue/land-git.sh` than main's copy runs a gate with the wrong budget
(`tooling/land-queue/landq.sh:184` already tells a caller to deploy main).

S6 — **repo tooling: stale locks and lander hygiene.** A small `tooling/land-queue` repair (stale `packed-refs.lock`
younger-than-N with no `lsof` holder, untracked package dirs in a lander clone) exposed as a `notre doctor` row rather than
two infinite `while` loops. Root from `jj workspace root`, never a literal path. `mem-guard.sh` documents the host policy
and stays out of the repo.

S7 — **step 2 of the landing queue (the big one).** `plans/09-decisions.md:187` already says it: `integration-queue` reads
and writes `land-queue.txt` (step 1, landed) and the shell scripts stay the writer and consumer "until the consumer itself
is a plugin (step 2)". S7 is that step, and it is what retires `landq.sh`, `qadd.sh`, `land-runner.sh` and `land-after.sh`
together: `landing.enqueue` ports `qadd.ts`'s refusals and `precheck-line.ts`'s precheck, the plugin's pump takes
`land-runner.sh`'s batching and bisect (the logic already exists in `tooling/fleet-lead/land-runner.ts`), `landing.*`
serves `status`/`cancel`/`wait`, and `hostLockPath` keeps one landing per host. Order matters: S5/S6 land first because
the deployed `tooling/land-queue/land-git.sh` must keep matching main while the consumer changes. No `plans/work/integration-queue-step2.md`
exists today — this slice should be written as its own plan when it starts, with the resume table `plans/09` asks for.

S8 — **council seats as skill data.** Seat argv (provider, model, effort, image rules) belongs in `ask-council` /
`blind-council` references, not a script with an API key path; `council:check` stays the one validator. Accounts stay
personal. Do this after S7, since a council run during a queue migration is noise.

## What moves to `AGENTS.md` / skills

Durable, project-wide, no fleet specifics:

1. **Paths come from config or a named env var.** A missing one is an error naming the setup command. (00-rules §9)
2. **One landing at a time per host, and never interrupt a running landing**; a stop is a settings change
   (`integration-queue.paused`) or a cancel of a run, not a `pkill`.
3. **Enqueue through the supported operation**, never by editing the queue file; if the operation refuses, fix what it
   names. (00-rules §30–32; lands in `AGENTS.md` with S7, when the operation is the only writer.)
4. **A batch runs from the workspace's own toolchain** (`./node_modules/.bin/...`, check the printed root) and heavy
   batches go remote (`AGENTS.md:109`, already there — make it the only wording).
5. **Cleanup is an allow-list**, never "everything except"; deleting a workspace needs its owner gone (no `lsof` cwd, no
   live thread). (00-rules §24–25; `plan-and-delegate` §10.3)
6. **A QA report has a home**: `verification/quality/`, open rows in `plans/17`. A postmortem has one too:
   `docs/incidents/` with the trigger, the recovery and the rule it changed.
7. **Every fleet script change keeps a `.bak` and names the host it runs on**; hosts and accounts in config, never in
   code. (00-rules §13 + golden rule 6; `fleet-machine-change`)

Stays personal, deliberately: `briefs/` (accounts, seat quotas, this fleet's names, the lead's working rules), `queue.md`,
`executors.txt`, `land.sh`, `mem-guard.sh`, `night-shutdown.sh`, `answers-*.md`. They are one person's operating state, not
the product's behavior.

## Left to do after the 2026-12-24 tools

- [ ] `notre catch-up installation` under 2 s on the live server. Measured 2026-12-24 after landing: 1.7 to 3.4 s, 12.6 s once just after a restart (cause unknown); the check waits its full second because the asks alone take 5 to 13 s. Waits for the asks read to get faster; its landing starts the next timing ^ccwrs6cf
- [x] Raw SQL reads and repeated status calls, counted again 2026-12-31 from the Claude Code session files. The orchestrator's SQL reads stopped on 28 December, as did its shell calls that evening, so these tools get no credit. Most of what is left: the landing lead looks up one mail by short id (`kq7vm4hd`). `agent.children` is used daily; `catchUp.installation` and `landing.main` hardly at all since 24 December, though a search finds both ^923pvr2h
- [x] `agents.mail` says in its description that an id may be shortened to 8 or more characters. It has worked since 2026-12-24, but only `agents.read` said so, and the landing lead still read single mails from the database by short id. Done 2026-12-31 (count `923pvr2h`) ^kq7vm4hd
- [ ] Record the CLI output of `landing.main`, the only new read without a recording ^p00pydyc
- [ ] `plugins/delegation/test/isolated-workspaces.test.ts` "a failed workspace names the workspace error" passes its 10 s limit on the fleet host eve, with this line (10.1 s) and without it (10.0 s): find what the first case of the file waits for ^dkwynz9r
- [x] Try the put-off rule on five tasks, with and without the text (orchestrator, 24 Dec: "Try it on five real tasks with and without the text"). Done 2026-12-24 on modelled tasks with stand-in Work tools. Work the agent found and left was saved 8 of 8 with the text, 0 of 8 without; what the person put off, 2 of 2 on both sides; no duplicates. Output grew about 45% (15.0k against 10.3k tokens). Five tasks show only a large difference ^qv7tm3xe
- [x] One week of real use of the put-off text, counted read-only 2027-01-01 (orchestrator, 24 Dec: "One week after it is live, count read-only from real threads"). About 0.5 % of the new lines repeat recorded work and 0.7 % were dropped or overtaken; saving takes 12 to 19 % of the output of turns that save, about 2 % of all output. Proof and limits: `plugins/workstream/README.md` ^wq5t8n3c
- [x] Put-off work that is never saved (owner, 24 Dec: "if not followed then ensure this is fixed"): counted again on 2026-12-27, two days after the text with the reason went live. In 50 replies read by hand none was clearly unsaved, one could not be settled; no signal is reliable enough for a reminder (WH40) ^pf7rmnd3
- [x] Visual reviews as the default (owner, 24 Dec: "i dont want to miss stuff to review and we have to be careful so we dont delete screenshots before i have reviewed them"), in the three slices of "Visual reviews" below; all three are built: the protection, the page with its list (`ac53e33e2165`) and the rule (`AGENTS.md`, baseline rule 16) ^rv4pgs8e

## Visual reviews

`DECIDED` (orchestrator, 2026-12-24; the owner can veto). A visual review is a question with a page attached: before and
after pictures, what changed, what to decide. No new system: questions hold the answer, artifacts hold the files.

1. **Protection, its own change.** `artifacts.remove` refuses while an open visual review holds the file and names the
   review; archiving the thread does not withdraw one; a timeout never answers one. A test each, red on today's code.
   Built: the store holds the files as `review:<questionId>`, in the table its own clean-ups already read, so they are
   safe before any other plugin loads. A review that ends unseen passes them to `unreviewed:<questionId>`.
   `questions.reviewed` says which stored files a person looked at. An id is the digest of the bytes, so a picture that
   only lies in a folder can be looked up the same way. The clean-up list takes a reviewed picture once the
   waiting days have passed since the review was sent (`pctrs3wn`).
2. **Page and list.** One template; open reviews are a filter of the questions panel. Answers: "Good", "Change this" with
   a text, "Later" (stays open, pictures stay safe). Works at 390 px; before and after at the same size, switched in
   place. Look at Chromatic, Percy and GitHub's image comparison, then one scoring round.
   Built: `questions.ask` takes the pictures and builds the page; what was borrowed is in
   [research](../../research/visual-review-page-2026-12-25.md).
   Left out on purpose, with the reason, so nobody proposes them again without knowing it:
   - An overlay that colours the differences: text that moves by one pixel lights up the whole page, so it hides the
     change it should show. The note beside each change says what to look at.
   - "Good" together with a note: an agent reads "Good" as finished, so the note would be lost. Words go with "Change this".
   - Our own font on the page: the page may load nothing from outside, and a font inside every page makes each stored
     review bigger for no gain in comparing pictures.
3. **The rule in `AGENTS.md`.** A visible change ends with a visual review. A plain fix that brings back what the owner
   asked for only keeps its pictures. Several small changes of one day go into one review. Agents keep making the
   before/after HTML pages too, until the owner says the review replaces them.
   Built: baseline rule 16.

One rule says "not reviewed yet": `Pictures` of the disk/44 change, where every picture counted as not reviewed. Agreed with
that thread: a visual review answered "Good" or "Change this" becomes the record it lacks (item `pctrs3wn`, built
here). "Later", a timeout, an archived thread or a record that cannot be read is "not reviewed".
The workspace check stays as it is: it asks whether a file is committed, not whether it was reviewed.

Pictures nobody attached, read in the code of `029f23c69446` on 2026-12-24, its tests not run here: stored pictures and
scratch folders that hold one are kept by every clean-up. A thread workspace's own `.tmp/` is kept because the folder
holds ignored files, also in a folder it named `build` or `coverage` (`pctrd7st`), for the sweep and for
`workspaces.remove`; `force: true` still deletes it. One hole is left, with that thread: the clean-up after moving a
thread to another machine does not look for pictures (`pctrm2vw`). All of this is on
main since 2026-12-25 (`81ab5cb6e8b3`). The automatic sweep is off on the
owner's installation.

## Open questions

1. Does the fleet keep `landq.sh` as an escape hatch after S7, or delete it with the plan? (The decision at
   `plans/09-decisions.md:187` implies delete; the lead should confirm before S7.)
2. Where do QA reports whose findings never get fixed go — `plans/17` only, or a per-surface file?
3. Answered: `deploy-lander` reads the `host` lines of `landq.conf`, and the queue runs it before each landing (2026-12-24).

## December 23 documentation hold

- [x] Finish request 3hmsy7xw: remove the December 7 pointer and its index row, point plans 09 and 17 at the new homes, trim the Tests of nine plugin READMEs. Done 2027-01-01: the page and its row are gone, plans 09, 17, 31 and 33 name `db-space.md`, `fleet-priorities.md` or the `jj file show -r 8350ffdc2d5c` command, each README keeps its run command, hand steps and gaps. research/lead-tools/queue.md and the verification/quality/qs-2026-12-12 reports were already gone. ^7kw4yn3r
- [x] Checked the sample worklist for request 3hmsy7xw on CachyOS. The panel and menu tests passed in `96ad87d51e3b1858` and the board tests passed in `dbe80c0ea1dbd215`. ^q4td6s2p

## Verification still open

- [ ] Prove the browser search of the `search-swarm` skill (ask `9kcfkt24`; the owner, 2026-12-27: "using browser use that is just fine"): one helper in Browser use answers with links and the text of a page `web.fetch` could not read, closes its tab even after an error, stops at a robot check. One agent at a time (ask `ymymktzc`, 2026-12-28: "feel free to use opencode browse too if the free search index run out of quota"). Starts with the next swarm; the ask is not built before ^s7wmb4rc
- [x] The search-swarm skill searches with web.search and its about field instead of a list of addresses; done 2026-12-29. Proof: the brief of the skill names web.search, checked against the index ids in plugins/web-tools/src/free-indexes.ts; not yet tried in a swarm. ^swrm9x2k
- [ ] Firecrawl becomes one more search and page reader in the same rotation as the free search indexes of `plugins/web-tools`, with the key `FIRECRAWL_API_KEY` (ask `3xxrnfkn`: a Firecrawl account made for our searches, "thats still needed"). It is used until its free monthly amount (1,000 credits) is spent, then skipped until the next month; never pay-as-you-go. Waits until the free indexes are on main and the key is stored; starts when both are true. ^frcrwk1d

## Browser use setup

- [x] **DONE** The set-up card's Run button is proven on the real app at `cce0596f8047` (line `l-eac6-setup-run`): run `2ce1e264b51c9732` presses Run, watches the command in the terminal it opened, and sees the step tick itself with no second press (then by the shell going quiet; since row `f7k2nq8s` by the command's exit code) — brief `.tmp/briefs/2026-12-27/setup-run-button.md` ^q2nt7bxs
  - The card's own markup (one tab per manager, none when one, Copy and no Run for a command with a hole) is drawn in run `010973379d5f230a` (6 tests), the manager's answers in `869c5c1854a77838`, and the whole-repository typecheck is green in `dba79bfa7d566870`.
  - Pictures: `.tmp/browser-use/2026-12-27/run/{card-tabs-1280,after-1280,card-390,after-run-1280}.webp` (no picture of the shell: its prompt shows this machine's real name, which a kept picture may not).
  - Three traps the first attempts hit: a shell is the owner's, so the page boots with `--token web-test-owner` and `NOTRECODE_WEB_OWNER=1` or Run answers "open the page as the owner"; the end of a command is `terminal.follow`'s `Running` change, never a stream of `terminal.run` (a mutation has none); and a plugin's own check may not open the run's temp root — the server process is restricted to the checkout — so the marker the test command writes lives under `plugins/plugin-manager/.runtime`.
- [x] **DONE** A setup command that fails at once no longer leaves its card on "Running…": it runs as the terminal's own process (`terminal.open` with a `command`), and its exit code answers. Proven in a browser by run `c1b5e37702b53491` (fails at once, stopped with Ctrl+C, two seconds then ticked) and with a real `npm install -g @opencode/browse@0.5.2` in a scratch folder ^f7k2nq8s
- [x] **DONE** The approved Browser use and setup stack through 1ab97ecc is based on PR 151 at 1e0f62c51510. The owner answered Good. On eve own-chrome.system.test.ts passed in 6c34af82157694d2, setup-run.system.test.ts in f967fd58e2af52d3 and 72 unit tests in 7c724644adc2c576. This covers the requested stack only, through the Run card. ^b3m9wq2t
- [ ] **NOT STARTED** The tab of an installed manager whose folder this server's PATH misses is proven by markup and by the manager's own answers (stub managers through the real `toolchain.packageManagers`), never in a browser: no host here has pnpm or bun installed off PATH. Prove it on such a machine, with a picture — the reviewer asked for that sentence in words instead of a hidden tab; starts there ^h8n2p5rk
- [x] **DONE** On eve, installed `@opencode/browse@0.5.2` with each manager's `add -g` in a fresh home, added the reported global bin to PATH, checked `command -v browse`, then ran `browse install --agent none`. Read the version and entry in `$XDG_CONFIG_HOME/browse/settings.json` and checked that each entry resolved to a file inside that home. ^r7wq2mz8
  - pnpm 12.31.0 (`7a9a25b06b1a3c21`) reported `$PNPM_HOME/bin` and recorded `$PNPM_HOME/bin/browse`. The first probe without the pnpm bin on PATH stopped at `pnpm bin -g`.
  - Bun 1.5.0 (passing Bun case of `a6d0138e8b279e6b`) reported `$BUN_INSTALL/bin`. Its browse link resolved to `$BUN_INSTALL/global/node_modules/@opencode/browse/dist/cli.mjs`, while Browse recorded `$HOME/.local/bin/browse`.
  - These are Browse's launch paths. Neither test paired Chrome or used a signed-in profile.
- [ ] **NOT STARTED** `council:check` reads a seat's score from its `SCORE <n>/10` line first: today `scoreOf` (`tooling/council/round.ts`) takes a `MEDIAN`, an `overall` or the last `<n>/10` in the text, so "SCORE 6/10 ... fixing 1-4 would make it 8/10" counts as 8 (S4c round 1, 2027-01-02; the orchestrator asked for this line). A unit test with that answer reads 6. Starts with the next council tooling change ^sc7rk2vq
