# `test:remote` on several machines: wall time, shard balance, slowest shard

`pnpm run test:remote -- system` runs one vitest shard per enrolled worker (`tooling/test-remote/shards.ts`). Its merged
report already prints the three numbers this bench is about, per run:

```
[remote] shard 1/2 on worker-a: exit 0 in 214.6s
[remote] shard 2/2 on worker-b: exit 0 in 268.1s
[remote] 2 shards in 271.4s (parallel, snapshot + run)
```

So the measurement is the run itself, not a script: wall time is the `N shards in Xs` line, each shard's own time is the
`in Xs` of its line, balance is `slowest / fastest` across shards, and the slowest shard is the one named. The threshold
that decides the next change is a 30 % gap: above it, shard by recorded per-file duration instead of by file count.

```sh
node verification/bench/test-remote/probe.ts worker-a=you@worker-a worker-b=you@worker-b   # is every worker ready?
# baseline: one worker, the reference a second machine has to beat
NOTRECODE_TEST_REMOTE_WORKERS='worker-a=you@worker-a' pnpm run test:remote -- system
# three rounds on two workers
NOTRECODE_TEST_REMOTE_WORKERS='worker-a=you@worker-a,worker-b=you@worker-b' pnpm run test:remote -- system
```

Write one row per round below: wall seconds, each shard's seconds, balance, slowest shard and its host.

| round | workers   | wall | shard 1 | shard 2 | balance | slowest shard |
| ----- | --------- | ---- | ------- | ------- | ------- | ------------- |
| —     | baseline  | —    | —       | —       | —       | —             |
| 1     | 2 workers | —    | —       | —       | —       | —             |
| 2     | 2 workers | —    | —       | —       | —       | —             |
| 3     | 2 workers | —    | —       | —       | —       | —             |

**Not measured yet.** The attempt on 2026-11-29 reached no run: on every machine this Mac can reach, at least one of the
four prerequisites below failed (the work order names `emi` + `m1`). No number above is a placeholder to be trusted —
the table is the shape the run fills in.

## The attempt from `builder-1`, 2026-11-30 07:45–08:00 CET

Second attempt, from the Linux executor instead of the Mac, and it reached no run either: this coordinator cannot
authenticate to a single worker, so the four commands above have still never run together. The two named workers are
`emi` (`emi-fixe`, Windows + WSL2, 16 cores) and `actual` (Linux); no shard started, so there is no wall, no transfer
time and no slowest file to record — only the reason.

One command per row. "unreachable" is a `connect` timeout on the port, not an auth refusal:

| target                             | address                                     | `:22`       | verdict                                                                                               |
| ---------------------------------- | ------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------- |
| `emi-fixe`                         | `100.64.0.24` (`emi@emi-fixe`)              | unreachable | the 2026-11-29 PowerShell default-shell fix never landed: `ssh emi@emi-fixe` no longer answers at all |
| `actual`                           | `100.64.0.25`                               | unreachable | tailscale `ping` answers in 2 ms; `:22` over the tailnet is dropped                                   |
| `ops-pi`, `raspberrypi`, `dokploy` | `100.64.0.26`, `100.64.0.27`, `100.64.0.28` | unreachable | same: tailscale transport up, `:22` dropped                                                           |
| `builder-mac`                      | `100.64.0.22`                               | unreachable | tailscale `ping` 62 ms, `:22` dropped; and it is a Mac, so it is no second Linux worker either        |
| `actual`, `builder-mac`            | `192.168.1.37`, `192.168.1.24` (LAN)        | open        | `Permission denied (publickey)`: the LAN path works, the coordinator holds no key to walk it          |
| coordinator itself                 | `builder-1`, `192.168.1.78`                 | —           | load average 12.24 / 10.75 / 11.52 after 3 d 20 h up: not an idle coordinator                         |

The key is the blocker, and it is outside the workspace: `~/.ssh` here holds `authorized_keys`, `config`, `known_hosts*`
and the GitHub deploy key `notrecode_deploy`. `id_ed25519` — the one the `Host *` block names, hence ssh's `no such
identity` warning on every attempt — is absent, and `SSH_AUTH_SOCK` is unset, so no agent answers either. Nothing in
`tooling/test-remote` can compensate.

`node verification/bench/test-remote/probe.ts emi=emi@emi-fixe actual=astahmer@actual` printed its header and then the first worker's
line without finishing: one connect timeout per step, so the probe cannot report a prerequisite the ssh channel never
opens. `node --run test:remote -- system` with no worker configured still refuses, as designed and as quoted above.

## What a worker needs, in the order the run checks it

`verification/README.md` has the operator's version of this list; `node verification/bench/test-remote/probe.ts` checks all four in
one command, seconds per worker, and leaves the run to fail on a worker that passes nothing else. The run enforces them
in this order, so a worker that fails one costs a message in the report and never a silent fallback to the Mac.

1. **A POSIX shell over ssh.** The bootstrap in `tooling/test-remote/main.ts` is one multi-line script handed to the
   account's shell, so sh, bash or zsh runs it; PowerShell and cmd do not.
2. **These tools on the PATH the bootstrap exports** (`$HOME/.nix-profile/bin:$HOME/.local/bin:$PATH`): `node`, `pnpm`,
   `bash`, `tar`, `flock`, `sha256sum`, `mktemp`, `sort`. `tooling/test-remote/worker.sh` uses `--null -T -`, `flock 9`,
   `sort -z` and `mktemp --`; macOS 26's own `tar` (bsdtar 3.5), `sort`, `mktemp` and `sha256sum` handle them
   (checked 2026-12-13), and only `flock` is missing there: the nixfiles `testRemoteWorker` module adds it.
3. **Not the machine running the coordinator.** The worker dials a port tunneled by `-R 127.0.0.1:<port>:…`, which
   binds that port on the worker: on the coordinator's own host the listener is already there.
4. **Room under the worker's home.** The bootstrap unpacks each run under
   `$HOME/.notrecode-test-remote/runs` (on disk, not a tmpfs `/tmp`); a node_modules cache miss
   unpacks 2–3 GiB there, so a full disk fails the first shard with `No space left on device`.

## The machines, probed 2026-11-29 22:45–23:00 CET

`node verification/bench/test-remote/probe.ts m1=astahmer@builder-mac builder-linux=astahmer@builder-1 emi=emi@emi-fixe`, exit 1
(4 failing steps):

| host                 | posix shell        | GNU tools               | not this host          | `/tmp` space    |
| -------------------- | ------------------ | ----------------------- | ---------------------- | --------------- |
| `builder-mac`        | ok: `/bin/zsh`     | ok: GNU tar 1.35        | **no**: it is this Mac | ok: 24 GiB      |
| `builder-1`          | ok: `/bin/bash`    | ok: GNU tar 1.35        | ok                     | **no**: 877 MiB |
| `emi-fixe` (Windows) | **no**: PowerShell | **no**: nothing on PATH | ok                     | **no**: no `df` |

Each failure, as the run and the probe reported it:

- `builder-mac` — `ssh builder-mac scutil --get LocalHostName` prints `Alexandres-MacBook-Pro`, the local host. Every attempt
  ended in `Error: remote port forwarding failed for listen port 60483` (then 60398, 60451, 60485, 60488, 60511: one per
  attempt, deterministic), and the same port forwards fine when the coordinator is not listening on it: the reverse
  forward binds the port this Mac already holds. Its GNU tools needed `flock` and GNU `tar` linked into `~/.local/bin`
  first (2026-11-29; since 2026-12-13 the nixfiles `testRemoteWorker` module provides `flock`, and BSD `tar` is enough).
- `emi-fixe` — `ssh emi@emi-fixe 'uname -a'` answers `uname : Le terme «uname» n'est pas reconnu…` from PowerShell, so
  the bootstrap's first line (`set -eu`) never runs. `ssh emi@emi-fixe 'bash -lc …'` does reach WSL2
  (`Linux 6.18.58.1-microsoft-standard-WSL2`, 16 cores, node 24, pnpm, GNU tar, flock), which is a ready worker behind a
  shell that ssh does not use by default.
- `builder-1` — `node_modules cache miss (a661aefafe66)` → `failed to import …/knip@6.48.0/…: No space left on
  device (os error 28)`. `/tmp` is a 7.8 GiB tmpfs at 89 %, held by other agents' checkouts (`/tmp/main-check`,
  `/tmp/mcx`, `/tmp/oldmain`, 1.9 GiB each) that this run does not own.

Two other hosts were tried and did not answer: `actual`, `m4-work` and `ops-pi` refuse `:22`; `raspberrypi` rejects the
key; `dokploy-ubuntu-4gb-fsn1-2` fails host-key verification.

## What unblocks the numbers

1. `emi-fixe`: point the Windows OpenSSH default shell at bash (or expose WSL's sshd on a port of its own) — then it is
   a ready 16-core worker, no repository change.
2. `builder-mac`: use a second _machine_ instead of this Mac; nothing in the harness can make the coordinator's own host a
   worker.
3. `builder-1`: free its `/tmp` — then it is a ready 12-core worker. Letting the worker bootstrap honour
   `TMPDIR` would need a change in `tooling/test-remote/main.ts`, outside this bench.
4. The coordinator's own SSH identity (2026-11-30): from `builder-1` the LAN reaches `actual` and `builder-mac` on
   `:22` and only authentication fails. Put the private key `~/.ssh/config` already names on that home, or start an
   agent, before scheduling another attempt from there.
5. `:22` over the tailnet (2026-11-30): every peer answers `tailscale ping` and drops `:22`, so a run over `100.x`
   addresses needs the tailnet ACL or host firewall to allow it; the LAN path is the working one today.

With (1) and (2) satisfied, and a coordinator that can authenticate as in (4), the four commands above are the whole
measurement. Above a 30 % balance the follow-up is a
duration-aware split in `tooling/test-remote/shard.ts`, tested against a skewed per-file duration fixture; until then
`shards.ts` keeps its one-shard-per-worker split, because nothing measured justifies changing it.
