# Dogfood J28: recovering a scratch installation into a second home (plans/17 T11)

**The operator's question.** "My scratch installation is the one I no longer trust. I have a second, empty directory.
Can I move my threads and my settings there, see what the move would do before it does it, and be sure nothing was
touched until I said so?"

**The answer, measured.** Yes, in three commands. An agent runs the first two; since 25 December 2026 only a person runs
the third, and an agent that tries is refused with the command to ask for. `notre backup create --out <archive>` writes the
archive; `notre backup preview <archive> --home <target>` prints the plan, verifies every checksum and writes nothing (it
does not even create `<target>`); `notre backup restore <archive> --home <target> --yes` applies it, and only then does a
second home list the source thread and resolve the source setting. `--yes` is required — without it the restore refuses
and names the flag.

**Who ran it, where, with what.** The J28 executor, worktree `gj28-28-dogfood-recovery` on
`Linux 6.18.58.1-microsoft-standard-WSL2 x86_64`, Node `v24.22.3` (the tree pins `24.11.1`), `notre 0.0.2` from source
(`node apps/cli/src/main.ts`). One scratch root, `/tmp/j28-dogfood`, holding the source home, its project and the empty
target directory; never `~/.notrecode`, no account, no credential, no provider call. **One run id:
`1e39430d-13c1-4c14-bbf6-555be411b5c0`** (`notre runs show` → `state: completed`, `kind: agent.turn`, 5 turns), run with
the scripted model (`NOTRECODE_SCRIPTED_MODEL`), so the mechanics are real and the model's judgement is not exercised.
The scratch root was removed after the run; the recorded turn below is what
[`apps/cli/test/backup-recovery-dogfood.system.test.ts`](../test/backup-recovery-dogfood.system.test.ts) replays.

**Original symptom.** `plans/17` T11 says `installation.backup` handles homes of hundreds of MB; the tests prove the
format on small homes. Before that claim can be measured, the whole path has to work as one an operator walks — a
seed, an archive, a preview that changes nothing, an explicit apply, a reopen — through the CLI and through an agent
that has only the commands.

## The discovery path, as a person walks it

1. `notre backup --help` names the three subcommands (`create`, `preview`, `restore`) with their summaries; nothing has to
   be guessed. `notre backup restore --help` names `--yes` and says restore is "destructive: asks first, or pass --yes".
2. `notre backup create --out <archive>`, in the source home: `wrote <archive>  <n> bytes  sha256 <sha256>`, the database
   size and migration count, the file count, and three `not included:` lines (secret values, `ai-accounts`, caches).
3. `notre backup preview <archive> --home <target>`: `restore … (from <source>, <time>) into <target> (fresh home) ·
   checksums verified`, then one line per file to add and the database target. The hint names the apply command, and
   `test ! -e <target>` afterwards still passes — **a preview creates nothing**.
4. `notre backup restore <archive> --home <target> --yes`: `restored … into <target>`, the same per-file lines, and the
   next step in the user's words (reopen with `NOTRECODE_HOME=<target> notre status`, export the secret variables, `notre
   plugins sync` if plugins had dependencies).
5. Reopening the target: `NOTRECODE_HOME=<target> notre threads list` names the source thread;
   `NOTRECODE_HOME=<target> notre config get secret-stores.writeTo --json` answers `value: file`, `source: installation`,
   `location: <target>/config.json`. The setting travelled in `config.json`, the thread in the restored database.

The exact commands and both outputs, scrubbed: [`backup-recovery-dogfood.txt`](backup-recovery-dogfood.txt).

## What the transcript is compared against

The agent's own tool results are the claim; the homes are the check. The test keeps both in one run: it spawns
`notre -p "<the recovery task>" --yes`, reads the three `shell.run` results back off the thread with `messages.list`
(exit codes and output: the restore is refused and the target still absent), runs the restore as the person, then reopens the target home and asserts the
thread id and title and the setting value and source. A transcript that says "restored" over an empty directory fails.

One honest surprise, recorded rather than smoothed over: the recovered home holds **two** threads. `backup create` ran
inside the home it copied, so its consistent snapshot also carries the thread of the turn that asked for the backup.
Harmless here, and worth knowing before reading a restored thread list as "exactly what I had".

## The failed comparison control

Measured twice, with only the third command changed:

- **Green (the apply).** `notre backup restore <archive> --home <target> --yes` →
  `✓ … the preview writes nothing, the explicit restore keeps the thread and the setting, and reopening the second home proves it 15.1 s`
  and again `29.7 s` on the `NOTRECODE_SCREENSHOTS=1` recording run.
- **Red (apply swapped for a second preview).** The same chain with step 3 as `notre backup preview <archive> --home
  <target>` fails at the state assertion, not at the wording:
  `AssertionError: expected [] to deep include { …(2) }` — the target home was never written, so its thread list is
  empty. Reverting the one command restores green.

`Verified: pnpm exec vitest run apps/cli/test/backup-recovery-dogfood.system.test.ts --project system → 1 passed`
(green after revert; the mutation above is the red).

## Findings, ranked (outside this order's Own: reported, not patched)

| #   | Finding                                                                                                                                                                                                                                                                             | Red evidence                                                                                                     | Cheapest fix                                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The preview's next-step hint has a misplaced backtick, so the command it hands the reader is broken: ``… (`notre backup restore <archive> --home <target>` --yes`) …`` — `--yes` sits outside the code span and leaves a stray backtick. `notre backup preview` prints it verbatim. | The artifact's `Run installation.restore with confirm: true (…)` line, and `packages/runtime/src/backup.ts:269`. | Move the closing backtick after ` --yes` in that template string (one line).                                                                                      |
| 2   | `installation.backup` copies the thread of the turn that runs it: a "clean copy" of a scratch install made by asking an agent in the same home is not clean. Neither the operation description nor the `create` output says so.                                                     | The recovered home lists two threads (`dogfood` run `1e39430d…`, thread `d0880569…`).                            | One sentence in the `installation.backup` description ("a backup taken from a turn also holds that turn's thread"), or drop it in the manifest's `excluded` list. |
| 3   | T11 itself is not retired by this: nothing here measures a home of hundreds of MB.                                                                                                                                                                                                  | `plans/17` row T11 still says "tests use small homes".                                                           | Unchanged: T11 keeps its (b) bench row.                                                                                                                           |

## What this does not prove

The model is scripted, so this is mechanics, not autonomy: the commands are the ones the by-hand dogfood found, and the
turn replays them. No home of hundreds of MB was archived (T11), no running server was migrated (the "live migration"
claims), and no real account, key or provider was involved. T11's own row in `plans/17` stays open with its bench plan;
this exercise gives it a reproducible recovery path and a control that fails when the apply is skipped.
