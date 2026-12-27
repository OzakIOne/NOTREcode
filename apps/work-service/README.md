# @notrecode/work-service — a shared list of open work on one Cloudflare Durable Object

Several people take work from one list without building the same thing twice
([plan](../../plans/work/workstream-backends.md)). **Not deployed and not connected to any command yet**: this is the
Worker, its rules and a test in local workerd with invented items.

## Layout

```
src/worker.ts   /workspaces/<name>/command and /list?since=<tag> → the workspace's object
src/object.ts   WorkServiceObject: protocol, token, role, size and rate checks, then one transaction per command
src/store.ts    the rules over SQLite: list, claims, people, invitations
src/secret.ts   random tokens and invitations; only their hashes are stored
```

Requests, answers and the HTTP client are in `packages/work-service-contract`, which the Worker shares with its clients.

## Rules

1. **Only public text.** A title and a text per item, sent by a maintainer. A contributor sends ids and numbers, never a
   sentence: a hand-in is the number of a pull request.
2. **One holder.** `Take` refuses every live claim. The same `operation` again answers the same claim. A claim lasts 7
   days and `Extend` renews it; a hand-in waits 14 days for the maintainer, who can extend it.
3. **A late write is refused.** Every write of a holder names the epoch and the claim number `Take` gave.
4. **A list replaces a known version.** `Publish` and `PublishDone` name the version they were built on; when it moved,
   read the list and build it again. Only rows that differ are written.
5. **People.** An invitation works once, for 7 days. Every computer has its own token. `Remove` ends tokens, claims and
   open invitations in one transaction. `SETUP_CODE` gives the first maintainer's token and nothing after that.
6. **Limits.** 120 requests a minute per token. Anyone who knows the address can still use up a free plan's daily requests.

Not built: a new epoch after a restore, the export, a maintainer's release of someone's claim, more people on one item.

`node --run test:remote -- run system apps/work-service/test/worker.system.test.ts` runs it and prints what a list of 321
items costs.
