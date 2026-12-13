# Memory hygiene: distill, purify, transfer, 2026-12-06

Owner ask (2026-12-06): a "dump" pass that moves what belongs in the code (AGENTS.md, docs, skills, tests) out of a
project's memory, a "purify" pass over personal and feedback notes, and an easy DSH → notrecode transfer of memory and
threads with an agent cherry-picking. The plan this feeds is [plans/work/memory-hygiene.md](../plans/work/memory-hygiene.md),
which also maps what exists (notrecode memory, sessions import, the DSH store schema read read-only, dshfiles memory).

## References

From the seats' knowledge (_recall_, not fetched; golden rule 19), what the plan took:

| Practice / product            | What it does                                                                           | Taken                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| GitHub Copilot agentic memory | notes cite code locations, are checked against current code, expire if not revalidated | anchors checked deterministically before any model call |
| Zep / Graphiti                | facts carry valid-from / invalid-at; new facts invalidate, never delete                | archive, not delete; supersede chains                   |
| Mem0                          | ADD / UPDATE / DELETE / NOOP decided against similar notes on write                    | the verdict vocabulary (keep, archive, rewrite, merge)  |
| Letta sleep-time agents       | tidy memory between sessions                                                           | skipped: no unattended passes (token cost, rule 1)      |
| Cursor / Windsurf memories    | the agent proposes, the person approves                                                | the approval gate; apply is human-only                  |
| ADRs, docs as code            | supersede, reviewed in a pull request                                                  | distill lands as reviewed revisions, never on main      |
| dshfiles memory               | archive, restore, history, review, use counts, citations                               | the archive/restore/history contract                    |

## Council

Seats through the official CLIs from a folder outside the repository: GPT 6.2 Sol (`codex exec -s read-only`), Claude
Opus 5.5 (`claude -p`), DeepSeek V4.1 Flash on OpenCode Go (`opencode run --standalone`, Mathias's key in the
environment, never printed). Round 1 carried only the neutral description.

| Seat           | Round 1 (neutral) | Round 2 (our default) | Round 3 (folded) |
| -------------- | ----------------- | --------------------- | ---------------- |
| Claude Opus    | no score          | 7/10                  | 8/10             |
| GPT Sol        | no score          | 7/10                  | 8/10             |
| DeepSeek Flash | no score          | 7/10                  | 8/10             |

Round 1 agreed on: one preview → approve → apply → journal envelope for all three passes; archive instead of delete;
deterministic truth checks (paths, symbols, hashes, age) before a model pass on the residue; never auto-apply. Ideas:
Opus and Flash both proposed mining "note injected, then the person corrected the agent" as a prune signal; Sol,
replaying old searches against the proposed state.

Round 2 findings folded: quarantine imported rows (prompt injection, secrets); usage signals only rank; paths checked at
the default branch at a recorded commit; scope authority; distill as a reconciling job; relational merges; human-only
apply; content-free history; egress preview. Round 3 findings folded: content verified on main rather than commit
reachability (squash), lease and heartbeat on `moving`, hash recorded at job start, audience widening in the preview,
hard delete purging every derived copy. Remaining, recorded in the plan: the replay eval (deferred).

## Answers, verbatim

### Round 1: the neutral description

Prompt: `r1-memory.txt`, quoted below.

> Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.
>
> A developer uses an AI coding tool that keeps long-term memory: short notes written by agents and the person (kinds such as preferences and feedback, project facts, decisions, external references), scoped to one project or global, searched and injected into future sessions. After months there are hundreds of notes: some are now false, some duplicate each other, and many are really project knowledge that belongs in the repository (agent instruction files, docs, how-to guides for agents, tests), where every agent and teammate sees it and it gets reviewed. The developer also wants to move memory and past sessions over from an older tool, picking which notes come along.
>
> Need:
> (a) a "distill into the repository" pass over one project's notes that proposes where each note should live and drafts the edit;
> (b) a "prune" pass where an agent re-checks the personal and feedback notes (filterable by kind) and archives those that are no longer true or relevant;
> (c) an import that lets an agent cherry-pick notes and sessions from another tool.
> Constraints: nothing is written, archived or imported without a preview the person approves; archived notes stay recoverable; available from the command line, a web UI and as agent tools; it spends tokens so it only runs when asked; private data never leaves the machine.
>
> Questions:
>
> 1. Which products or practices handle memory curation, consolidation and staleness best, and why?
> 2. What to copy and what to skip from each.
> 3. The steps of a safe distill, prune and import, with previews.
> 4. How to check cheaply that a note is still true.
> 5. One idea we would not think of.

#### Claude Opus 5.5

```text
OUGABOUGA

## SHOWCASE

**1. Who does curation best**
1. ⚠ GitHub Copilot agentic memory: as far as I remember, each note cites code locations. The note is checked against current code before use and expires about 28 days after it was last validated. Strongest staleness model I know.
2. ⚠ Zep/Graphiti: facts carry valid-from and invalid-from times. New facts mark old ones invalid instead of deleting them, so history stays.
3. ⚠ Mem0: on each write the LLM picks ADD, UPDATE, DELETE or NOOP against similar notes. Simple dedupe.
4. ⚠ Letta "sleep-time" agents: tidy memory in the background, between sessions.
5. ⚠ Cursor and Windsurf: agent proposes a memory, person approves it. Rules files hold project knowledge.
6. Architecture Decision Records (ADRs): one record "supersedes" another, never edited in place.

**2. Copy / skip**
1. Copy: citations and expiry (1.1), invalidate-not-delete (1.2), the 4-operation vocabulary (1.3), approval gate (1.5), "supersedes" links (1.6).
2. Skip: silent background writes (1.3, 1.4), automatic deletion (1.1), always-on consolidation that burns tokens (1.4), opaque memory UIs.

**3. Safe flow, same for all three passes**
1. Snapshot the store, read-only.
2. Agent writes a plan file. Per note: action, target, evidence, draft diff, confidence.
3. Preview the same plan in CLI, web UI and agent tool. Approve per item or in bulk.
4. Apply. Distill: edits land in a new jj revision, normal review. Prune: soft archive with reason, `superseded_by` and an undo log. Import: staging area, private-data redaction, dedupe by embedding against existing notes, cherry-pick, then commit with origin recorded.
5. Distilled note becomes a pointer ("moved to AGENTS.md§X") and its original is archived.

**4. Cheap truth check**
1. Anchor each note to evidence: file path + content hash, symbol name, command, URL.
2. Deterministic first: does the path still exist, is the symbol still there (grep), did the hash change, how old is the note? Unchanged anchor → still true, zero tokens.
3. Only notes whose anchor changed, or that have no anchor, go to the LLM. Batch them, small model.

**5. Idea you would not think of**
1. Log every time a note is injected into a session, and whether the person corrected the agent in that session. Note injected, then contradicted → prune candidate. Note never retrieved in N sessions → prune candidate. Ranking costs zero tokens and uses real behavior, not guesses.

## FEEDBACK NEEDED

1. "Private data never leaves the machine" against LLM passes: a cloud model gets the note contents. Local model only, or redact first then use the cloud?
2. Feedback notes that are really rules: should distill also suggest turning them into lint rules or tests, so they fail loudly once wrong?
```

#### GPT 6.2 Sol

```text
OUGABOUGA

**SHOWCASE**

1. **What to copy.** Git and ADRs make project knowledge reviewable. Copy diffs and links to superseding decisions. Skip personal preferences in shared files. Mem0’s similarity matching surfaces merge candidates. Copy candidate discovery. Skip automatic merges. Letta’s core and archival memory illustrate selective recall. Copy explicit archive lookup. Skip agent-controlled writes.

2. **Approval.** Give the CLI, localhost web UI and agent tools one local preview-and-apply API. Run curation only on request, with search and inference on-device. Show exact diffs and selectable operations. Bind human approval to those selections and source versions. Refresh the preview if inputs change.

3. **Distill.** Give every project note a proposed destination or reason to keep or retire it. Draft standing rules in `AGENTS.md`, workflows in guides or skills, facts and references in docs, decisions in ADRs, and executable invariants in tests. Promote only shareable material. Archive originals selected for retirement after verifying their replacements.

4. **Prune.** Filter personal and feedback notes by kind and scope. Preview keep, merge or archive decisions with evidence. Leave uncertain notes pending. Ordinary recall uses active notes. Archives preserve provenance and support restore.

5. **Import.** Read the old export locally. Let the agent propose individual notes and sessions, then let the person approve rows. Preview scope mappings, duplicates, conflicts and redactions. Preserve source IDs for safe retries. Store approved transcripts as inert history.

6. **Check cheaply.** Start with the note’s cited source. Reuse a prior check if its source hash is unchanged. Otherwise inspect the current file or config, or run one focused test. Check preferences against newer explicit feedback in the same scope. Use age to prioritize review.

7. **Rehearse recall.** Replay a few old searches against the proposed state. Flag queries that lose their only useful source, or results that expose a note beyond its approved audience.
```

#### DeepSeek V4.1 Flash (OpenCode Go)

```text
OUGABOUGA.

**SHOWCASE**

⚠ knowledge only, nothing run.

1. Best in class:
- Zep/Graphiti — temporal edges with `invalidated_at`; staleness is data, not guess.
- Mem0 — explicit ADD/UPDATE/DELETE/NOOP consolidation ops.
- Letta — agent-owned memory blocks plus sleep-time rewrite pass.
- Claude Code / AGENTS.md — global vs project layering, file wins over memory.
- Docs-as-code (ADR, runbook, how-to skill) — curation reviewed in PR.

2. Copy: temporal validity, explicit ops, visible editable list, repo layering, provenance tags, dry-run first. Skip: silent auto-consolidation, opaque vector-store writes, importance scores that hide notes, whole-file rewrites, auto-import without cherry-pick.

3. One envelope for all three: plan → diff → approve → apply → journal with undo.
- distill: cluster one project's notes → classify repo/global/personal/drop → map destination (AGENTS.md rule, docs/, how-to skill, test) → emit patch + per-note rationale → approve subset → branch commit.
- prune: filter kind=preference/feedback → verdict keep/archive/update + reason → preview archive list → archive as tombstone with TTL → undo.
- import: read-only adapter → inventory notes+sessions → preview table → cherry-pick → normalize schema → conflict check → dry-run → write with source provenance.

4. Cheap truth check, no LLM first: grep referenced path/symbol/flag; git mtime and rename; lockfile version; link check; retrieved/confirmed age. Residue only goes to one batched tiny judge with the note plus three retrieved snippets. Cache verdicts.

5. Non-obvious: mine the correction signal. Note injected, next user turn corrects it → that pair is a negative label, ranked above any heuristic. Never-retrieved notes earn a decay flag. Curation becomes evidence-driven and nearly free.

**FEEDBACK NEEDED**

1. Archive = tombstone row or file moved to a repo `memory/archive/`? Affects recoverability and review.
```

### Round 2: our default

Prompt: `r2-memory.txt`, quoted below.

> Answer from knowledge only; do not run commands or edit files. Answer in at most 300 words.
>
> Round 2 of a design council. Round 1 asked how an AI coding tool should curate its long-term memory notes (kinds: user, feedback, project, reference; scopes personal/project/team): distill project knowledge into the repository, prune stale personal/feedback notes, and import notes and sessions from an older tool by cherry-picking, all with previews. Here is the proposed design. Critique it.
>
> 1. archive/restore: soft archive with a reason becomes the normal way to retire a note; hard delete stays an explicit opt-in. Archived notes leave search and the prompt digest and stay listable and restorable.
> 2. review {project?, kinds include/exclude (default user+feedback), scope}: a deterministic pre-pass first (paths, symbols and commands a note names still exist; age; how often it was injected and when; superseded; duplicates by hash and similarity), then a model pass on the residue only. It stores a review with a verdict per note (keep, archive, rewrite, merge) and its evidence; nothing else changes. apply {reviewId, picks} applies the chosen rows and refuses a row whose note changed since the review.
> 3. distill {project}: for each project/reference/decision note, propose a destination (agent instruction file rule, docs page, how-to skill, test, lint rule, keep in memory, drop) with a draft patch. apply writes the chosen patches as one described revision in a fresh isolated workspace (never main; normal review and landing) and archives the source notes with "moved to <path>" once that revision lands.
> 4. import {source, project mapping}: a read-only adapter over the old tool's store; an inventory (counts by kind and scope, duplicates against existing notes by hash); an agent marks pick/skip with a reason; the person approves rows; rows are written with their source id so a re-run is idempotent. Past sessions go through the existing session archive and thread import.
> 5. Usage signals: count injections per note and corrections that followed, to rank prune candidates.
> 6. Model passes use the installation's configured route after redaction; a local-only option exists. Every operation is on CLI, MCP, web and agent tools, and spends tokens only when asked.
>
> Questions: 1. What would you change, ranked? 2. Anything you would insist on? 3. Score /10 as is.

#### Claude Opus 5.5

```text
OUGABOUGA. Design good bones. Some holes.

**SHOWCASE**

**A. Changes, ranked**
1. ⚠ Imported notes are untrusted text. An old store can hold prompt injection or secrets. Quarantine imported rows, show them as data, scan for secrets, and keep them out of the digest until a person approves each row. Source id alone also misses edits made in the source after import. Store the source hash too and show "changed upstream" on re-run.
2. ⚠ Usage signals are weak evidence. Counting corrections after an injection is correlation, not cause. A rare but critical note (security rule, deploy gotcha) gets few injections and still matters. Rank with the signal but never archive on it alone. Add a `pinned` flag that pruning skips.
3. ⚠ Path checks depend on the branch. A path missing on a feature branch is not stale. Check against the default branch at a recorded commit, and store that commit in the review.
4. ⚠ Scope authority is missing. Who may archive or distill a team note? Require the owner or a team role. A personal review must never touch team rows.
5. ⚠ Archive-on-land needs a clear end. If the revision is abandoned, the notes stay active, so say so. Also link the note to the revision id, not only the path, because paths move.
6. ⚠ Archived notes stay forever. Purge after N days if wanted, and make hard delete easy for notes holding secrets.
7. ⚠ Merge needs provenance: the merged note keeps its source ids, and restoring it brings the originals back.

**B. Insist on**
1. An agent tool may run `review` or `distill`, but `apply` on user or feedback notes needs a human. Otherwise the agent prunes the rules written to correct it.
2. An append-only audit log for archive, restore, apply and import.
3. Redaction runs before every model call, local-only route included.
4. A before/after check: replay a few sessions with the pruned digest to show behavior did not get worse.

**C. Score**
1. 7/10 as is. 8.5 with A1, A2, B1.

Nothing else — all good.
```

#### GPT 6.2 Sol

```text
OUGABOUGA

## SHOWCASE

1. ⚠ **Enforce scope everywhere.** Apply access checks to search, review evidence, deduplication, and model inputs. Show who gains access and require explicit approval before widening it. Treat imported notes and transcripts as untrusted data.
2. ⚠ **Make apply recoverable.** Bind approval to the exact preview and every affected note version, including merge targets. Apply each merge atomically. Record enough state to resume interrupted work and undo merges or rewrites.
3. ⚠ **Verify distillation before archiving.** Use one revision per logical change. Check that the guidance is discoverable or that the test or lint rule enforces it. Verify the content in the target branch after landing, including squash merges. Recheck the source version, retain any undistilled knowledge, and record the landed revision and path.
4. ⚠ **Preview sessions thread by thread.** Show attachments and destination scope before selection. Namespace source IDs by installation. Send source edits and project remaps through review again.
5. ⚠ **Use signals to rank review.** Resolve references against a named revision and inspect command references statically. Show how often each note was eligible alongside its injection count. Count corrections explicitly linked to the note. Use age and similarity to prioritize inspection.

**I’d insist on** one permission and approval contract across all interfaces, local-only enforcement covering embeddings and telemetry, and hard deletion that purges derived review content and indexes with a defined backup expiry.

**7/10.** Preview, selective apply, and restore are sound defaults. Scope leakage and interrupted writes are the biggest unresolved risks.
```

#### DeepSeek V4.1 Flash (OpenCode Go)

```text
OUGABOUGA.

**SHOWCASE**

1. ✓ Solid bones: preview-first, archive-not-delete, refusal on changed note, spend-only-on-ask. Right instincts.
2. ⚠ Biggest hole: step 3 has no lifecycle. "Archive once revision lands" is fire-and-forget across two systems. Crash between write and archive, patch rejected, patch heavily rewritten → source note lost or duplicated. Needs durable job + reconciliation + undo.
3. ⚠ Verdict-per-note is too flat. `merge` is relational — needs target, not a row. `rewrite` with no drafted text is a wish.
4. ⚠ Staleness check hashes the note only. Target files drift too. Hash target content, and distinguish *renamed* path from *deleted* path — else deterministic pre-pass prunes healthy notes.
5. ⚠ Injection-count is a weak, gameable signal. High injection often means high value. "Corrections after" attribution is noisy and means logging prompt content. Demote to tiebreaker; never sole basis for archive.
6. ⚠ Import: hash dedupe misses near-dupes across schema drift. Idempotency key must be composite `(source, source_id, version)`. Provenance must stay visible and re-pullable.
7. ⚠ One hand-written adapter per old tool is maintenance tax. Define one normalized schema, capability-detect.
8. ⚠ "Redaction" unprovable unless the preview shows the exact bytes leaving. Add budget cap and diff-size cap.

**Ranked changes**
1. Distill landing→archive as idempotent reconciling job with undo.
2. Relational merge edges; hash note *and* target.
3. Usage = tiebreaker only; `feedback` notes human-verdict-only.
4. Composite import keys, near-dup detection, visible provenance.
5. Verifiable egress preview, budget caps, global audit log.

**Insist**: every archive reversible and re-linkable; every write idempotent; nothing auto-applied without picks; review record persisted so next pass reuses evidence.

**Score: 7/10** — good design, unfinished lifecycle.

**FEEDBACK NEEDED**
1. How long must a landing watcher live before it gives up and leaves the note unarchived — and who is told?
```

### Round 3: folded design

Prompt: `r3-memory.txt`, quoted below.

> Answer from knowledge only; do not run commands or edit files. Answer in at most 150 words.
>
> Round 3 of a design council on curating an AI tool's memory notes (archive/restore, review, distill into the repository, import from an older tool). The round-2 design was scored 7/10. These changes were folded in:
>
> 1. Imported rows are quarantined: shown as untrusted data, secret-scanned, out of search and the prompt digest until a person approves each row; idempotency key (source installation, source id, source content hash); a re-run shows "changed upstream".
> 2. Usage signals (injections, linked corrections, eligible count) only rank and break ties; they never archive a note alone. A `pinned` note is skipped by prune.
> 3. References a note names are checked against the default branch at a recorded commit stored in the review; target content is hashed; renamed and deleted paths are told apart.
> 4. Scope authority: a personal review never touches team notes; team notes need the owner or a team role.
> 5. Distill is a durable reconciling job: notes are marked "moving" with the revision's change id; archived only when that revision is reachable from main and its content verified there; an abandoned or timed-out revision (default 14 days) leaves them active and notifies the person.
> 6. Merge is relational: the merged note keeps its source ids; restoring it brings the originals back. A rewrite verdict carries the drafted text.
> 7. Applying verdicts on user and feedback notes is human-only; agents may run review and distill and propose.
> 8. An append-only history for archive, restore, apply, import and merge.
> 9. Redaction before every model call; the preview shows how many notes and bytes leave, with a budget cap; local-only routes allowed.
> 10. Hard delete also purges derived review rows and index entries; purging old archived notes is opt-in.
>
> Questions: remaining blocking issues only, then a score /10.

#### Claude Opus 5.5

```text
OUGABOUGA. Three things still block.

**SHOWCASE**

1. ⚠ **Squash and rebase merges break distill.** Squash and rebase give the landed code a new commit id. So "the revision is reachable from main" is false even after a successful merge. The job then times out, the notes stay active, and the same knowledge sits in both the prompt and the repository. Fix: count the job done when the verified content is on main. Use the change id or patch id only as a hint.
2. ⚠ **Append-only history keeps what hard delete removes.** If history rows keep note text or secrets, a hard delete leaves them behind. Fix: keep only ids and hashes in history, or redact those rows when a note is hard-deleted.
3. ⚠ **Edits during "moving" or after a merge have no rule.** A note can be edited while its distill job runs. A source note can change before its merged note is restored. Fix: record a hash of each note when the job or merge starts. If the note has changed since, stop and send it to review instead of archiving or overwriting.
4. ⚠ Smaller gap: the import scope isn't set. Who approves team-scoped rows from the older tool?

**Score: 8/10.** Fix items 1 to 3 and the design is 9/10.

**FEEDBACK NEEDED**

1. Should history hold content, or only ids and hashes?
```

#### GPT 6.2 Sol

```text
OUGABOUGA

**SHOWCASE**

1. ⚠ **Stale approvals.** Bind verdicts to note versions and reference hashes. Recheck references at apply time and atomically check note version and eligibility before changing state. Edits, restores, and new pins must survive delayed jobs.
2. ⚠ **Distill authority.** Require human approval of the exact patch and destination before publishing. Recheck scope permissions at publication and archive. Distilling a personal note can expose it to the whole team.
3. ⚠ **Hard delete.** Purge managed copies in merged notes, cached digests, and queued jobs. Keep audit events content-free, prevent replay from recreating deleted notes, and define retention for backups, repository history, and model providers.
4. ⚠ **Prompt injection.** Approved notes and repository text can still carry malicious instructions. Enforce tool permissions and write approval outside the model.

**8/10**
```

#### DeepSeek V4.1 Flash (OpenCode Go)

```text
OUGABOUGA

**STILL BLOCKING**

1. **Moving state has no liveness** — the 14-day timeout only frees notes after death. Need a lease/heartbeat, else a crashed job hides them for two weeks. Also who re-arms a "moving" note if the same note is touched by a second distill?
2. **Merge/restore collision** — restoring originals when a source id's row has since diverged (edited upstream, or merged twice) is undefined; restore could duplicate or resurrect stale text. Verdict must say merge target and the originals' new state.
3. **Human-only rule is too narrow** — it names rewrite verdicts and user/feedback notes. Merge, apply on team notes, and quarantine approval are equally destructive; put them under the same gate.
4. **Quarantine exit** — no rate or batch model for approving imports, and no path if the upstream installation disappears mid-review.
5. **Redaction scope** — embeddings/vector caches count as "derived"; hard-delete must purge them too.

**SCORE: 8/10** — structural gaps closed; the five above are edge-semantics, not architecture.
```
