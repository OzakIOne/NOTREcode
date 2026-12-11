# How should a long changelog let a person jump to a day, and a failed subagent say what happened?

Owner, 2026-12-11/12: the Workstreams changelog over 90 days is hundreds of lines with no way to jump to a day or see one
change's exact ids, time, work item and thread; and a failed subagent's opened card showed the word "Failed", a disabled
Retry with "Claude Code ran this subagent inside its turn: ask the turn again to retry it." and a link, so the person could
not tell what it was asked, how far it got, why it failed or what to do.

Artifacts: [artifacts/changelog-rail-subagent-card-2026-12-12/](artifacts/changelog-rail-subagent-card-2026-12-12/)
(`ask-rephrased/` the neutral prompt and three verbatim answers, `refs/` reference pictures with their sources below,
`council/round-1`, `council/round-2` the visual rounds, `captures/` the final screens).

## 1. Outside answers (ask-rephrased, one round, both needs)

Claude Opus 5.5, GPT 6.2 Sol and DeepSeek 4.1 Flash, from outside the repository, no names or code
([prompt](artifacts/changelog-rail-subagent-card-2026-12-12/ask-rephrased/prompt.md)).

Changelog — all three: sticky day headings with a count (GitHub's commit list), a busy-day strip or rail (Google Photos'
scrubber, a contribution strip, Sentry), details opened in place so the list keeps its scroll (Linear's peek, Sol and
Flash: inline rather than a sheet), copyable ids, the exact time with its zone, the work item, and an explicit "none" when
something is not recorded; on a phone the rail becomes a jump control.

Failed subagent — all three: what it was asked first, then how far it got, then why it failed (Temporal's input, GitHub
Actions' failed step, LangSmith's input/output); never a disabled Retry: a subagent the app runs gets Retry or Stop, one an
external CLI ran gets what works (open its call, copy its failure details). All three, unprompted: "draft a follow-up to
the parent" from the failed helper's brief, progress and error.

## 2. References

| Reference                                  | Picture                                                                                                                                                                                                                       | What we took                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| GitHub Desktop, History                    | [refs/ref-desktop-commit.png](artifacts/changelog-rail-subagent-card-2026-12-12/refs/ref-desktop-commit.png) from docs.github.com/en/desktop/making-changes-in-a-branch/viewing-the-branch-history-in-github-desktop          | one line per change, its time; details beside it (we open them in place instead) |
| GitHub Actions, failed step                | [refs/ref-actions-failed-step.png](artifacts/changelog-rail-subagent-card-2026-12-12/refs/ref-actions-failed-step.png) from docs.github.com/en/enterprise-server@3.19/actions/how-tos/monitor-workflows/use-workflow-run-logs | the failure opened first and readable                                            |
| The thread's own turn rail (DSH's minimap) | `apps/web/src/web/views/turn-rail-component.ts`                                                                                                                                                                               | one mark per unit, its length its weight, a press jumps, the current one marked  |

The turn rail itself could not be reused: it lives in `apps/web`, which a plugin may not import; the day rail repeats its
shape in the workstream plugin.

## 3. What was built

1. **Changelog** (`plugins/workstream`): a day rail beside the list (month label, day number, a bar as long as that day's
   sentence count, the jumped day marked; a press scrolls to the day), a phone Jump to day select in its place, sticky
   day headings with their count, and a quiet chevron per sentence (shown on hover, always on a phone) opening its
   details in place: the revision title, copyable commit and change ids, the exact landing time with its zone, the work
   items it advanced and their threads, or "No work item linked" / "None recorded". `workstream.board`'s changelog
   entries gained `change` and `items` (optional keys). Days group in the person's own zone, so the time never reads a
   day later than its heading.
2. **Subagent card** (`plugins/delegation`): an opened row reads Asked, then Steps · N for a CLI subagent, then Why it
   failed (the error in a quiet danger box), Answer or Latest; a failed CLI subagent offers Copy failure details (its
   task, last five steps and error, to paste back into the turn) instead of a disabled Retry; a maocode child that cannot
   be retried says what to do instead, with no button.

## 4. Visual council

| Seat                     | Round 1 (changelog / card) | Round 2 (changelog / card) |
| ------------------------ | -------------------------- | -------------------------- |
| Claude Opus 5.5          | 7 / 7                      | 6 / 7                      |
| DeepSeek Flash (mathias) | 8 / 8                      | 9 / 9                      |
| DeepSeek Flash (alex)    | —                          | 8 / 8                      |
| GPT Sol                  | usage limit                | usage limit                |

Round 1 median 7.5 (two seats). Folded: the tooltip covering the sentence removed, days grouped in the person's zone (a
line under Dec 10 said it landed Dec 11), month labels and stronger rail bars, a wrapping revision title on a phone, the
day heading no longer behind the phone's sticky Jump to day. Round 2: `council:check` → median 8, three seats, two
providers. Folded after it: copy icons on the id chips and taller rail targets (Opus).

## 5. Gaps, recorded

1. A landed revision records no thread: "Threads" lists only the threads of the work items it names, and few revisions
   carry a `Work-Item` trailer today, so most lines read "None recorded".
2. A subagent's task arrives already cut to one line (`oneLine`, 200 characters) by `delegation.turnChildren`: the card
   cannot show the whole brief; its thread or call has it.
3. A maocode child's card has no step trail (only a CLI subagent's steps are recorded), and Retry is offered even for an
   error a retry will repeat (an invalid request) — Opus asked for both.
4. The rail does not follow the scroll: it marks the day last jumped to, not the one in view.
5. "Draft a follow-up to the parent" (all seats) is reduced to Copy failure details.
