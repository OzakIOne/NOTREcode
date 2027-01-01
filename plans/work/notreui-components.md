---
work: plan
id: x7qa2m9p
workstream: rcjhw814
short: notreui
audience: internal
---

# Which agent reports need a component?

**Runs and Changes first.** A reader often needs one exact identifier from a report. A generic List can do this with a copy action, but the writer must supply the identifier twice. Both new components accept rows of quoted label, reference and optional detail. One shared drawing uses the existing UI kit Copy button. It copies the full reference alone, never runs a command or navigates to a guessed destination.

## Evidence on 2026-12-27

A read-only sample of agent messages, without tool payloads, other authors and fenced examples, was counted by syntax. Among the messages with a card comment, Card came first, then Metrics and Metric, Table, Badge and Progress; Text and Stack were rare. These are syntax matches, not proof of successful rendering.

The original prompt in plugins/notreui/src/instructions.ts demonstrates the first six names together. It mentions LineChart separately and requires a skill lookup and validation for other components. This is a plausible discovery cost, not causal evidence. List, Timeline, Gallery, Comparison, Checklist and Steps already have drawings. Teach existing shapes before adding more.

The need is how often the syntax appeared in messages without a card, in words; one message can count for several rows. Order weights usefulness beyond the existing catalog. Only the first two add prompt text, about 25 tokens together by character count, model dependent.

| Need | How often | Choice | Added prompt tokens |
| --- | --- | --- | ---: |
| Multiple run or thread references | most often | New Runs with copy per ID | ~13 |
| Multiple file or revision lines | often | New Changes with copy per path or SHA | ~12 |
| Two distinct clock times | often | Timeline and Event already order entries | 0 |
| Two different byte sizes | sometimes | LineChart for timed samples, Comparison for pairs | 0 |
| Decision or comparison tables | sometimes | Table already supports badges | 0 |
| Multiple command → verdict lines | rarely | Table or Runs when an ID exists | 0 |
| Markdown checkboxes | not seen | Steps for reports, Checklist for editable state | 0 |
| Inline Markdown pictures | not seen | Gallery for images, questions for review | 0 |

IDs are distinct 16-digit hex strings or UUIDs. File lines contain a path ending in ts, md, json or css, or a 12-digit hex revision. Clock times can be durations, tables can serve other purposes and IDs can refer to unrelated objects. "Not seen" covers only the literal syntax in this sample.

## References and follow-up

[Vercel Task](https://elements.ai-sdk.dev/components/task) groups work under a label. [assistant-ui ToolFallback](https://www.assistant-ui.com/elements/tool-fallback) separates tool status from details. [Thesys C1](https://docs.thesys.dev/legacy/library) offers a component library for structured responses. [Slack context blocks](https://docs.slack.dev/reference/block-kit/blocks/context-block/) keep metadata compact. Keep visible results and quiet identifiers together, with a specific accessible copy label.

- [x] “handover open” for Runs and Changes. The orchestrator deferred static checks to the combined pass. Inspected all 12 desktop and phone captures in `.tmp/notreui/2026-12-27/compact/review/` (run 3471092f65a3d486). The comparison page is `compact/index.html`. The orchestrator opens the owner review. Drawing and aggregate-only scripts in `.tmp/notreui/2026-12-27/`. Proof: ec272a9ec737 and 96d3c58ec9a0, plugins/notreui/src/card-text.ts ^v4n7x2aq

## Test runs and changed files, second drawing (2026-12-27)

The owner preferred the dshfiles test card to the compact Runs list and called Changes "fine-ish" (asks g14y5hk9, dehe79ct, j6zsjdhf, 97jvzkn3).

**One test drawing, two places.** The results card of project-checks is already a partial port of `@dshfiles/test-runs` (MIT). It keeps its receipt, Run again with a confirm, redaction and recovery command. What it lacks moves into one shared drawing, `packages/web-plugin/src/test-run.ts`, that the results card and the NOTREui `TestRun` component both use:

| dshfiles shows | Ours before |
| --- | --- |
| Tally bar of passed, failed and skipped | text only |
| All, Failed, Skipped and Slow filters with counts, empty ones left out | none |
| File rows that unfold into tests under their describe suites, failing first | flat list of files |
| Status and duration per test, "timed out" in words | none |
| Only the failed count is red, one green check for the run | whole summary coloured |
| Error name apart from the message, hint, legend on the diff, tinted lines | one block of text |
| Further stack frames, Copy and Rerun per failure | first location, Ask to fix only |
| Folded when green, open when failing | per check only |

**What an agent writes stays small.** `TestRun([passed, failed, skipped], "6.3s", [failures], [files])`. `Runs` stays for run and thread references.

**Changed files, compared.** GitHub: path, counts, a five-square bar. Linear: name first, quiet folder, counts. dshfiles: total line, four rows then "all N", a press opens the diff. The Files panel already has the best row of ours (typed icon, name first, folder dimmed, counts, status letter). Choice: that row becomes the shared one, under one total line, with four rows before the fold, and a press opens the diff of the thread. The five squares are left out: they repeat the counts and cost width on a phone.

Stages: report parser and contract; shared test drawing; shared file row with its opener; results card on the shared drawing; the two NOTREui components; pictures at 1280 and 390, one failing and one green.

Left for after the owner's review of the two cards (orchestrator, 2026-12-28: "after the owner's review. Record each as an item with its own id now"). dshfiles has all three; the review's answer starts them:

- [ ] Rerun one failed test from its failure. Ours repeats the whole run, after a confirm. ^r3rnf4t7
- [ ] A running state inside the card while its tests run. Ours only changes the Run again button. ^r5nst8g2
- [ ] A preview of a file's diff when the pointer rests on its row in the changed files. Ours opens the diff on a press. ^h6vpr9d3

Found on the phone pictures of the checks card (orchestrator, 2026-12-29: "on the phone, the checks card's summary line breaks inside '(exit 1)'. Record it as a work item"):

- [x] The summary line keeps "(exit 1)" whole: the card joins the exit code to its word with a no-break space, like the "· 4.2s" before it. Proof: `plugins/project-checks/test/ui.effect.test.ts` red without the fix (723d3f2fcd5d3953), green with it (3ee3e6e717ec2216). ^ex1nbsp7
