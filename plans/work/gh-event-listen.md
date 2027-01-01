---
work: plan
id: gedzy2ds
workstream: rcjhw814
short: Ghlisten
audience: internal
---

# `gh event listen` for pull request waits

Owner's ask zqxcdfty ("should we use this ?", 2026-12-28). Listening is built and off by default
(`pullRequestEvents`, [plans/05](../05-execution-durability.md)); what a real try proved, and what it did not, is below and
in row TR3 of [plans/17](../17-verification-debt.md).

- [x] One real try on a new private scratch repository, with a separate copy of gh 2.108.0 (ask zqxcdfty, owner: "yes ok"). Proof: run on 28 December, 77 s, every step passed; numbers under "The real try" ^jfgtc6st
- [ ] Delete the archived private repository `notrecode-gh-listen-scratch` (ask zqxcdfty). It waits for the owner's own yes to the deletion; nothing else is left on GitHub ^dkp4vw7r
- [ ] gh 2.102.0 to 2.108.0 on the M4, the M1 and a fleet host (ask zqxcdfty). The try was good; it waits for the build and comparison on a fleet host, then for the owner's yes to the sudo steps below by name; nothing else needs it. Untested: whether a password typed at the App Store step gets through; the prepared fix removes that step on the M4 and the M1, and only the way back still runs it. Details below ^vyg6wtk1
- [x] A push makes a wait for checks fire with `checks … none` before any check has started, with plain polling too (seen in the real try; the orchestrator asked for its own item). Repair: `none` is no checks event, with a test that is red first. Proof: `github-pr.test.ts` (red: `pr:acme/app#12:checks:b2:none`) and the wake test in `github-pr-events.test.ts` ^h4n8w2cz
- [x] A one-time wait on a pull request that is closed without a merge did not end: it kept asking GitHub, and the agent was not told (found while reading h4n8w2cz; the orchestrator asked for its own item). It ends now and says that a reopened pull request needs a new wait. Proof: `ended-wake.test.ts`, red first ^m7c3q9ry
- [ ] A standing wait (without `once`, which a plain wait for checks is) does not end when its pull request is merged or closed. Left out of m7c3q9ry: ending it tells the agent once more after every merge, one extra turn each time. Waits for the orchestrator's choice; their answer starts it ^q5d8t3xe

## The real try

One run on the M4 on 28 December through the real `github.pr` source with `pullRequestEvents: auto`, gh 2.108.0, on a
private repository with invented content. One sample per event; times count from the start of the gh call that made the
change, so they include that call (about 1.2 s).

| Change | gh's event line | The source's event |
| --- | --- | --- |
| second commit | 3.7 s | 5.4 s |
| conversation comment | 3.4 s | 5.1 s |
| pull request closed | 2.0 s | 3.8 s |

- GitHub accepted all six event types at the first call, `com.github.pull_request.comment.created.v1` included.
- The connection was cut for 20 s and a commit made meanwhile. gh kept the same process and retried by itself; it was
  attached again 20.4 s after the connection came back. No event line came for that commit. The look that follows gh's
  new "Listening for events." found it 2.0 s later, 41.9 s after the commit.
- The listener ended after the close. Its subscription was still listed and was deleted by the try; none is left.
- Not tried: reviews, checks, merge conflicts, a comment by someone else, a longer cut, the 24 h expiry.

## The gh update

Prepared in nixfiles, two commits, not pushed, not switched on any machine. The first takes gh from the official release
archives; the second looks for CleanMyKeyboard in Applications before it asks the App Store tool to install it.

| Machine | Commit to switch to | Compared with the live generation on 28 December |
| --- | --- | --- |
| M4 | `744a19c623a09f19ef615c513fda082b3ba9ccdb` | built: only gh and the app check differ |
| M1 | `5e0cc37821a6cb5e8d97be9ffcf476dd6f08bdd4`, the same two commits on `54cf4458e700`, which matches what runs there | built on the M4: only gh and the app check differ |
| a fleet host | `744a19c623a09f19ef615c513fda082b3ba9ccdb` | not built |

Order: M4, M1, a fleet host, one at a time; the M1 and a fleet host only in a moment the landing lead gives.

The sudo steps of a Home Manager switch, read in the activation scripts of the three live generations and the scripts
they call:

| Machine | Today, with any switch | With the prepared commits |
| --- | --- | --- |
| M4 | `mas install 6468120888` | none, while the app is installed |
| M1 | `mas install 6468120888`, and `sudo -n pmset -c sleep 0 disksleep 0` because `disksleep` is 10 | only the `pmset` step |
| a fleet host | `sudo -n cmp` on every switch; `sudo -n install` only if the polkit rule differs; `sudo -n ln` for codex only when that link is wrong (it is right today) | the same |

`sudo -n` never asks for a password. `mas install` ran because `mas list` finds no app while Spotlight indexing is off,
as on both Macs. `mas` 7.0.0 starts a plain `sudo` for it, which may ask; nixfiles stops the step after 120 s.

a fleet host is built and compared in a quiet moment from the landing lead: its test queue is long. After the try both Macs still
ran the generations compared above (287 and 251), so those two comparisons stand.

Before the owner gets a command: build again and compare again with each machine's live generation, because it or
`~/.claude/settings.json` may have changed. That file is a separate one on the M4 (`fastMode: false`), and a switch
replaces it. gh is not signed in on a fleet host.

The M4 command. The backup ending is new each time, so an older backup is never put back, and nothing happens when no
backup was made:

```sh
b="hm-$(date +%Y%m%d%H%M%S)"; nh home switch "$HOME/dev/nixfiles?rev=744a19c623a09f19ef615c513fda082b3ba9ccdb" -c macbook -b "$b"; if [ -f "$HOME/.claude/settings.json.$b" ]; then mv -f "$HOME/.claude/settings.json.$b" "$HOME/.claude/settings.json"; fi; zsh -lc 'gh --version; gh auth status'
```

The way back on the M4, to generation 287. **Read this before using it:** that older generation still runs the App Store
step. It may show a password prompt, and goes on by itself after 120 s with a warning; whether a password typed there
gets through is untested.

```sh
bash /nix/store/8nzl9k9g5z5wg03ih2yv92qqp9c5rfnf-home-manager-generation/activate
```

The one question for the owner, after a good try and the new comparison:

> gh 2.108.0 is ready for the three machines, one at a time, each with a way back. May it be switched on?
>
> - M4: no admin step.
> - M1: one admin step, `sudo -n pmset -c sleep 0 disksleep 0`: on mains power the Mac and its disks never sleep.
> - a fleet host: `sudo -n cmp` reads one rule file on every switch; `sudo -n install` replaces that file only if it differs.
>
> None of these asks for a password.
