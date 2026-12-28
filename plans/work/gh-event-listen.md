---
work: plan
id: gedzy2ds
workstream: rcjhw814
short: Ghlisten
audience: internal
---

# `gh event listen` for pull request waits

Owner's ask zqxcdfty ("should we use this ?", 2026-12-28). Listening is built and off by default
(`pullRequestEvents`, [plans/05](../05-execution-durability.md)); what is unproven is row TR3 of
[plans/17](../17-verification-debt.md).

- [ ] One real try on a new private scratch repository, with a separate copy of gh 2.108.0 (ask zqxcdfty, owner: "yes ok"). It waits for the orchestrator to have read the script. Afterwards: write the result into TR3, and ask the owner separately about deleting the archived repository ^jfgtc6st
- [ ] gh 2.102.0 to 2.108.0 on the M4, the M1 and cachyos (ask zqxcdfty). It waits for a good try, then for the owner's yes to the sudo steps below by name; nothing else needs it. Untested: whether a password typed at the App Store step gets through; the prepared fix removes that step on the M4 and the M1, and only the way back still runs it. Details below ^vyg6wtk1

## The gh update

Prepared in nixfiles, two commits, not pushed, not switched on any machine. The first takes gh from the official release
archives; the second looks for CleanMyKeyboard in Applications before it asks the App Store tool to install it.

| Machine | Commit to switch to | Compared with the live generation on 28 December |
| --- | --- | --- |
| M4 | `744a19c623a09f19ef615c513fda082b3ba9ccdb` | built: only gh and the app check differ |
| M1 | `5e0cc37821a6cb5e8d97be9ffcf476dd6f08bdd4`, the same two commits on `54cf4458e700`, which matches what runs there | built on the M4: only gh and the app check differ |
| cachyos | `744a19c623a09f19ef615c513fda082b3ba9ccdb` | not built |

Order: M4, M1, cachyos, one at a time; the M1 and cachyos only in a moment the landing lead gives.

The sudo steps of a Home Manager switch, read in the activation scripts of the three live generations and the scripts
they call:

| Machine | Today, with any switch | With the prepared commits |
| --- | --- | --- |
| M4 | `mas install 6468120888` | none, while the app is installed |
| M1 | `mas install 6468120888`, and `sudo -n pmset -c sleep 0 disksleep 0` because `disksleep` is 10 | only the `pmset` step |
| cachyos | `sudo -n cmp` on every switch; `sudo -n install` only if the polkit rule differs; `sudo -n ln` for codex only when that link is wrong (it is right today) | the same |

`sudo -n` never asks for a password. `mas install` ran because `mas list` finds no app while Spotlight indexing is off,
as on both Macs. `mas` 7.0.0 starts a plain `sudo` for it, which may ask; nixfiles stops the step after 120 s.

cachyos is built and compared only after a good try, in a quiet moment from the landing lead: its test queue is long.

Before the owner gets a command: build again and compare again with each machine's live generation, because it or
`~/.claude/settings.json` may have changed. That file is a separate one on the M4 (`fastMode: false`), and a switch
replaces it. gh is not signed in on cachyos.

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
> - cachyos: `sudo -n cmp` reads one rule file on every switch; `sudo -n install` replaces that file only if it differs.
>
> None of these asks for a password.
