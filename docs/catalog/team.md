---
readme: plugins/team/README.md
---

A team is a signed roster of installations working on the same repository, with no central server and no account. The installation that creates the team signs every version of the roster with its Ed25519 installation key; a teammate joins by pasting a single-use invite code. The shared identity is the repository remote, normalised so `git@github.com:Acme/app.git` and `https://github.com/acme/app` are one team. Off by default: joining a roster makes this installation visible to teammates.

Every commit a thread workspace lands carries `Maocode-Thread: mao://<installation key>/thread/<id>`, so a pushed commit names the thread that made it without a server. The trailer is on by default and switchable per installation, project and thread, or off for one shell with `NOTRECODE_NO_TRAILERS=1`; off means no trailer at all.

## Use cases

1. **Two people, one repository, no account**: the owner runs `mao team create <project>` and `mao team invite <team>`, then pastes the code. The joiner runs `mao team join <url> <code>`, verifies the signed roster itself and keeps it; `mao team list` shows it on both sides.
2. **Find the thread that made a commit**: `mao thread-of <commit>` reads the `Maocode-Thread` trailer with `jj log -r <ref> -T description` (falling back to `git log -1 --format=%B`) and answers the thread, whether this installation holds it locally, a peer holds it through a grant, or neither — with the next step in that last case.
3. **Open a link someone pasted**: passing a `mao://<key>/thread/<id>` link instead of a commit resolves the same thread with no project, and so does a served UI URL that carries the thread id.
4. **Turn commit tracking off**: `mao config set team.commitTrailers false --project` stops the trailer for one repository; `--thread <id>` narrows it to one thread; `NOTRECODE_NO_TRAILERS=1` covers one command. A commit made before that keeps the trailer it already has.

## Key settings

1. `team.commitTrailers`: stamp `Maocode-Thread` on the commit a workspace snapshot or integrate writes (default on; installation, project and thread scopes).
2. `team.enabled`: load the plugin at all (default off).
