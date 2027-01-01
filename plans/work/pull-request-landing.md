---
work: plan
id: prtrdy28
workstream: rcjhw814
short: Prcheck
audience: internal
---

# A pull request lands only when it is ready

Status: built 2026-12-29 and handed over, not landed yet. P1 to P5 are built and every refusal has a red proof. Not proven: the contract test with
the real `gh`, skipped on a host whose `gh` has no login. The staging and shell regressions passed on the fleet. Resume here when the landing hold is lifted.

The person who asked, 2026-12-28: "we need a way to ensure a PR is always draft before u do that", meant as: a pull request
is taken only once it is no longer a draft. A part of a draft had landed as copies and the draft was then closed by hand.
The check is code: nobody has to remember it.

- [x] A pull request is taken, and closed, only through the checks P1 to P5 below. Proof: unit run `c85a22e6f4bc0d59` (176 tests) and system run
  `73f4a7b9a5c1c8dd` (28 tests), and one red proof per refusal — ask kt2t53nv ^k7pr4sdg

## P1. The mark

A revision made from a pull request carries one line in its text, on its own line:

- `Pull-Request: #<number> at <40 hex>`: made from that pull request, at that head commit.
- `Pull-Request: #<number> not taken: <why>`: the text only talks about it.

One pure module, `plugins/integration-queue/src/pull-request-mark.ts`, reads a line's texts and answers its marks, or why
the line is refused. A text that names a pull request (`pull request 12`, `pull request #12`, `PR 12`, `PR #12`, a
`github.com/<owner>/<name>/pull/12` link; any letter case) with no mark for that number is refused. So is a mark that cannot
be read, and two marks of one line that give one number different heads.
A bare `#12` is not enough to name one: queue numbers and list items look the same.

## P2. The reading

One reader of `gh pr view --json`: the fields and the schema `plugins/workstream-github/src/pull-request-refs.ts` has today,
with `isDraft` added, move to `@notrecode/workspace` and both plugins import them. The queue runs `gh` through the process
service, because its consumer has no kernel. The repository is the one the queue's `origin` names.
A read that fails is asked three times, 5 s apart, 20 s at most each. After that it is a refusal, never a pass.

## P3. The landing refuses

| When                                                     | Text                                                                                                   | Next step                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| draft                                                    | `Pull request #12 is still a draft, so nothing of it lands.`                                           | `Wait until its author marks it ready for review, then enqueue again.`                                                           |
| closed, not merged                                       | `Pull request #12 was closed without being merged, so nothing of it lands.`                            | `Ask its author to reopen it, then enqueue again.`                                                                               |
| another head                                             | `Pull request #12 has new commits: this line was made from 0123456789ab and its head is now ba9800000000….`    | ``Take the new commits, write `Pull-Request: #12 at <head>` in the revision, then enqueue again.``                               |
| no answer                                                | `GitHub did not say whether pull request #12 is ready, so nothing of it lands: <reason>.`              | ``Run `gh pr view 12 --repo <owner>/<name>` on this host until it answers, then enqueue again.``                                 |
| named, no mark                                           | `The text of <commit> names pull request #12 but not the commit it was made from.`                     | ``Add the line `Pull-Request: #12 at <head commit>`, or `Pull-Request: #12 not taken: <why>` when the line holds nothing of it.`` |

Asked at every way into the queue (`landing.enqueue` for a revision and for a thread, `integrations.enqueue`,
`landq.sh enqueue`, `landq.sh stage`, a requeue) before anything is written, and again for each verified commit right before
its push, over the texts of the commits that push would add to the base. There the line that carries the mark ends
`refused` with the text above, and the other lines of its batch wait for a new gate without it.

### A commit by somebody else (orchestrator, 2026-12-28)

A copy can keep silent about its pull request, but it keeps its author. So a commit whose author is not one of the queue's own
is refused unless its own text carries `Pull-Request: #<number> at <head>`, or it is reachable from a head another commit of
the line marks that way (a pull request taken whole, as a merge). `not taken` does not cover it.

Own is decided by the author's e-mail address, letter case ignored: the `user.email` of the queue's checkout (git's or jj's), and the
addresses of the `integration-queue.ownAuthors` setting (empty by default; the shell queue reads the same list from its configuration). A name is
never enough: anybody can carry it. No address stands in this repository. With no address to compare with, the line is refused.

| When             | Text                                                                                                     | Next step                                                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| another author   | `Commit <commit> was written by <name>, and its text does not say which pull request it comes from.`      | ``Add the line `Pull-Request: #<number> at <head commit>` to its text, then enqueue again. If <name> lands here too, add their address to <setting>.`` |
| no own address   | `This host has no address to tell the queue's own commits from others, so nothing lands.`                 | ``Run `git config --global user.email <address>` here, or fill <setting>, then enqueue again.``                                                         |

It is asked where the other refusals are asked: at every way in, and before each push.

## P4. Closing

`landing.closePullRequest { number, landedAs?: [{ commit, as }], leftOut?: [{ commit, reason }], confirm? }`, on every channel.
It reads the pull request and fetches its head. Each of its commits must be on the base (itself, or the same patch), be
named in `landedAs` with a commit that is on the base and carries the mark of this pull request, or be named in `leftOut`
with a reason. It refuses a draft, one already closed or merged, one GitHub does not answer for, and one with a commit in
none of the three, which it names. Without `confirm: true` it answers what it would do and changes nothing. With it, the
pull request is read once more and, still ready with the same head, closed. It writes no comment.

`prSteward.merge` refuses a draft too.

`DECIDED` The workspace guard for landing commands also refuses direct `gh pr close` and `gh pr merge` in a queue checkout, through both `shell.run` and the launched agent's `shell.guard`. The checked close operation still calls GitHub through its own process service. If that call fails, read the current state and preview the checked operation again.

- [x] Refuse direct close and merge commands and correct the next step after a failed close. The shell and close tests failed in c2cbfc964346b043 and passed in c98b475bf58199f9. Mail 4cc85619 ^pr9cmd7s

## After the first review

- The own addresses are a setting of the whole queue, `integration-queue.ownAuthors` (`own_authors` in `landq.conf` for a lander),
  not of its fleet: a queue without a fleet has the same rule. In a jj checkout `jj config get user.email` counts as own too.
- A refusal at enqueue is given only after the base was fetched, so commits that already landed never refuse a line.
- A base that cannot be fetched right before the push requeues as `cannot-fetch-origin` does today; it refuses nobody.
- The remote is the one the queue pushes to, never a fixed `origin`.
- The lander's rebase changes commit ids: the line that carries a refusal is found by reading each branch with the same rules.
- `PRs #12` and `pull requests 12` name a pull request too.
- `landedAs` accepts a mark whose head is any commit of the pull request: what landed before a later push did land.

## P5. Proof

Every refusal has a test that is red without its check, with recorded `gh` answers and invented names. One contract test
reads one merged pull request of a public repository with the real `gh`, read only, and is skipped by name where `gh` has no login.

## Showing "Merged"

GitHub shows Merged only when the pull request's own head commit is reachable from the base. Copies never are.
First try, 2026-12-28, by hand on one pull request: the landed commit was pushed to the author's branch after the base already
had it. GitHub closed the pull request by itself, with 0 commits left and no merge date. That way does not work in that order.

`DECIDED` (orchestrator, 2026-12-28, mail e9eb66f1; the owner wants "Merged"): a finished pull request of a contributor lands as
one merge commit, the base first and the pull request's own head second. Nothing is pushed to the author's branch. Our
corrections are separate commits on top of the merge; only conflicts with the base are solved inside it. The merge commit's
text carries `Pull-Request: #<number> at <head>`. The lander accepts such a line as it is (`stage()` in
`tooling/land-queue/land-git.sh`) and refuses it once the base has moved. Until the two items below are built, the landing
lead makes the merge by hand, and never sends it through `plugins/integration-queue/src/landing-staging.ts`.

- [x] A pull request taken whole shows Merged on GitHub. Proof: #151 landed as merge `1894752fd3c` and GitHub shows it as merged, 2026-12-27 — mail 547dd578 ^mg5hw7rt
- [x] One command makes the merge again on the newest base, with the pull request and its head commit in the text, and keeps the corrections on top: `node tooling/land-line/remerge.ts <tip> [--repo <dir>]` copies the merge and its corrections with `jj duplicate` onto `main@origin` and the same head, keeping what the old merge held and the old commits as they were. Proof: `tooling/land-line/test/remerge.test.ts`, fleet runs 4cdd96dc5d5687d9 red, 03fbca932750fab4 green ^mk6rb3wd
- [x] Staging refuses a merge before rewriting the author’s commits, including a merge below corrections. The scratch origin case failed in a7279b498169a590 and passed in ea856ac019c554c8. Mail e9eb66f1 and 4cc85619 ^st8gm4xn

`DECIDED` Keep merge lines on the existing enqueue path. The lead pushes the reviewed tip to a fleet branch with the current main first and the author's head second in the merge. The lander checks those parents and rejects a stale merge.
