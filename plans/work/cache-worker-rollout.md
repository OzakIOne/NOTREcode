---
work: plan
id: cwrk7n2p
workstream: rcjhw814
short: CacheWorker
audience: internal
---
# Trusted remote workers on the shared result cache

> **Status: plugin removed 28 December 2026, owner's choice, ask f5t7tjn4.** The `plugins/cache` plugin and its routes are gone. The Worker (`deploy/src/cache-worker.ts`), the `tooling/cache` CLI and the wire API stay; this plan's history is kept.

Status: provisioned plan + verifier landed 2026-12-01 on `ga7-1-worker-cache-rollout`. 2026-12-04: the R2 Worker is
deployed and two darwin machines are enrolled; cross-machine hits and the cold/warm numbers are in §8b (does not pay
on a first landing). The receipt pair (§6) was still not recorded. Base:
`main@origin` `029a1adad`. This file serves the fleet result-cache line the planner numbers VISION 11.23; the ledger row
itself belongs to the lead.

2026-12-12, multi-endpoint (`l-cache-any`, on top of `l-rename2-env`): the client now takes an ordered list of
coordinators (`NOTRECODE_CACHE_URLS`, or a `NOTRECODE_CACHE_CONFIG` file), reads from any that answers and writes to all
of them — `tooling/cache/urls.ts`, `main.ts`, `tooling/land/cache.ts`, `build-bundle.ts` (manifests and blobs) and a
receipt that records the list (§6). Done: one client everywhere, the receipt contract at `version: 2` with a shared
endpoint required. Missing: a real receipt pair (no second enrolled worker and no `wrangler tail` window — unchanged
from §8b), and the R2 Worker / `notre serve` side is untouched because it already serves one endpoint at a time.

What it is for: two trusted Linux worker accounts, each with its own home, local store and 0600 signing key, read and write
**the same** coordinators (the R2 Worker in `deploy/src/cache-worker.ts` or `notre serve`'s `/v8/artifacts` mount; more than
one may be listed, and a worker reads from any that answers and writes to all). A pass one worker earns (`typecheck:all`,
`fmt:check`, a unit test file) is served to the other, and the evidence is a pair of receipts
`tooling/cache/worker-receipts.ts` accepts. Not a second cache implementation: the wire API, the keys, the
trusted list and the keys are `tooling/cache`'s own (`store.ts`, `keys.ts`, `cache.ts`, `urls.ts`), and the gates are the
land's own (`tooling/land/gates.ts`), so a worker's pass is the exact pass a land reuses.

## 1. What this proves, and what it does not

| Proves | Does not prove |
| --- | --- |
| Two homes, two keys, one shared coordinator: B consumes A's signed passes with an empty local store, without rerunning | A second cache: the Turborepo `/v8/artifacts` API and Ed25519 enrolment are adopted, not rebuilt |
| The static gates (`typecheck:all`, `fmt:check`) and the `unit` project are keyed identically on both workers | The `system`/`acceptance` suites: no keyed selection exists for them yet |
| A wrong or absent read credential falls back cold (a rerun, never a hit) | Any write from a PR, an agent subprocess, an arbitrary snapshot or an unreviewed checkout: those are refused by policy, not by a key |
| Rotation and revocation as edits to each machine's own trust list (`~/.notrecode/trusted-keys.json`) | That a fleet task can carry the key: the signer and the cache token stay in the trusted local launcher (§2) |
| One reviewed commit, one toolchain, green runs, and each hit naming the *other* worker | Two-host behaviour from one-host fixtures: a rehearsal on one machine is labelled as such (§8) |

## 2. Provision the coordinator

The coordinator is the R2 Worker (the default) or `notre serve`, possibly on more than one host (`NOTRECODE_CACHE_URLS`
lists them in preference order; a worker reads from any that answers and writes to all). One team, two bearer tokens:

- reads: `NOTRECODE_CACHE_READ_TOKEN`, writes: `NOTRECODE_CACHE_WRITE_TOKEN` on the R2 Worker; on `notre serve`,
  `cache.readToken` / `cache.writeToken` as `secret:` aliases (`notre secrets set CACHE_READ_TOKEN`, `notre config set
  cache.readToken 'secret:CACHE_READ_TOKEN'`). An installation with no write token refuses every PUT.
- Client side both are sent the same way: `NOTRECODE_CACHE_TOKEN`. Worker A gets the write token (it earns passes), worker
  B gets the read token only.

```bash
# One time, on the machine that owns the coordinator (or in the Worker's dashboard):
wrangler secret put NOTRECODE_CACHE_READ_TOKEN    # paste a long random value; never in argv, never in a file in the repo
wrangler secret put NOTRECODE_CACHE_WRITE_TOKEN
wrangler deploy --config wrangler.cache.jsonc
```

A token that reaches a worker reaches it through a 0600 file the worker owns (§4), never through a fleet task payload, an
environment block a coordinator reads or a command line.

## 3. Enrol both keys before recording anything

The trust list is local to each machine: `~/.notrecode/trusted-keys.json`, or `.notrecode/trusted-keys.json` in the
checkout when it exists. It is never committed. Enrol on both workers **first**: a gate counts only passes signed by a key
in the list of the machine it runs on.

```bash
# On each worker, with its own signer file:
node tooling/cache/main.ts enroll --write   # adds this machine's name and public key to its own list
```

Then add the other worker's name and public key to each list, copied from that worker's own list.

Enrolment refuses a name that is already listed with another key: a rotation removes the old key first (§7), never a
silent replacement.

## 4. Provision the two workers

Two separate unix accounts on the two Linux hosts — never one account, never one `HOME`, never one `NOTRECODE_CACHE_DIR`.
"Worker home" in a receipt means the *cache home*: `$HOME`, or `NOTRECODE_CACHE_DIR` when set.

```bash
# On worker A, as its own account (repeat on worker B with worker-b / vibe-linux-b):
sudo adduser --disabled-password --gecos '' worker-a
sudo -iu worker-a
fnm install                                   # the pin comes from .node-version, not from a shell default
git clone --no-checkout <repo-url> ~/reviewed/notrecode && cd ~/reviewed/notrecode
git -c advice.detachedHead=false checkout <full 40-hex sha>   # the reviewed commit both workers run
pnpm install --frozen-lockfile                # exact versions: a drifted lockfile fails instead of resolving

# Its own signing key, 0600, outside the store so a cold-run wipe keeps it:
NOTRECODE_CACHE_SIGNER_FILE="$HOME/.cache/notrecode/signer.json" node tooling/cache/main.ts keygen --name vibe-linux-a --write
stat -c '%a %U %n' ~/.cache/notrecode/signer.json              # 600 worker-a — the seed is the secret
```

The environment the worker's own launcher exports (a 0600 file, `systemd` `EnvironmentFile=` or sourced by the launcher
script below — the fleet never builds it):

```bash
install -d -m 700 ~/.config/notrecode && install -m 600 /dev/null ~/.config/notrecode/cache.env
cat > ~/.config/notrecode/cache.env <<'EOF'
NOTRECODE_CACHE_URL=https://cache.example.net
NOTRECODE_CACHE_TEAM=notrecode
NOTRECODE_CACHE_TOKEN=<this worker's token: the write token on A, the read token on B>
NOTRECODE_CACHE_SIGNER_FILE=/home/worker-a/.cache/notrecode/signer.json
EOF
```

`~/.config/notrecode/cache.env` is the one place a token lives on a worker. Nothing in a receipt, a plan, a task payload or
an argv prints it.

## 5. The pinned-base recipe: earn and consume

`tooling/cache/worker.ts` (S5) does not exist at this base, so this recipe uses only what is here: the land's
`Gates.gateList` / `Gates.runGate` with `openCache`, and the cache CLI for the unit project. The launcher keeps the
credential-holding environment local:

```bash
install -m 700 /dev/null ~/run-gate.sh
cat > ~/run-gate.sh <<'EOF'
#!/bin/sh
set -eu
cd "$HOME/reviewed/notrecode"
set -a; . "$HOME/.config/notrecode/cache.env"; set +a
exec node --input-type=module - "$@" <<'TS'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Console, Effect, Layer, Option } from 'effect'

const repo = process.cwd()
const [sha = '', names = 'typecheck,fmt'] = process.argv.slice(2)
const { Gates } = await import(`${repo}/tooling/land/gates.ts`)
const { openCache } = await import(`${repo}/tooling/land/cache.ts`)

const program = Effect.gen(function* () {
  const host = yield* Host
  const cache = yield* openCache({ cwd: repo })
  if (Option.isNone(cache)) return yield* Console.error('no result cache: enrol this worker key and set NOTRECODE_CACHE_URL')
  let failed = false
  for (const name of names.split(',')) {
    const gate = Gates.gateList({ regen: false, budgetRange: { base: sha, tip: sha } }).find(candidate => candidate.name === name)
    if (gate === undefined) return yield* Console.error(`unknown gate ${name}`)
    const outcome = yield* Gates.runGate({ gate, cwd: repo, cache: cache.value })
    failed ||= !outcome.ok
    yield* Console.log(JSON.stringify(outcome))
  }
  if (failed) yield* host.setExitCode(1)
})
NodeRuntime.runMain(program.pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
TS
EOF
chmod 700 ~/run-gate.sh
```

```bash
# Worker A: earn the static passes for the reviewed commit. One JSON line per gate; `cached` in `detail` is the hit.
~/run-gate.sh <full 40-hex sha> typecheck,fmt

# Worker B: with an empty local store, consume them. A hit prints `{"name":"fmt","ok":true,"detail":"cached <key> from vibe-linux-a"}`.
rm -rf "$HOME/.cache/notrecode/task-cache"
~/run-gate.sh <full 40-hex sha> typecheck,fmt
```

```bash
# The unit project, both workers: the CLI's own report line, `--trust signed` so only an enrolled key counts.
node tooling/cache/main.ts vitest --project unit --trust signed
```

Rules that keep the numbers meaningful:

1. **The key describes the working tree, not the branch.** `readTree` folds `git ls-files` with the tracked files the
   worktree changed or added, so untracked (non-ignored) files count and ignored ones never do. Run on a clean checkout of
   the reviewed commit; `git status --porcelain` empty is the precondition.
2. **Frozen install, one toolchain.** The key includes the Node binary, the platform and the digest of
   `node_modules/.pnpm/lock.yaml`: a different Node or a resolved-instead-of-frozen install keys different bytes and can
   never hit.
3. **A red gate stores nothing** and a run whose inputs moved while it ran stores nothing, so a hit is always a green pass
   for exactly the bytes under it.
4. **Unit results are import-graph based, not filesystem traces.** The graph records what a run imported, so a file that
   reads a data path outside its imports can still be served a stale pass. That is why only the `unit` project is
   cacheable and `system`/`acceptance` are not.
5. **Receipts are recorded, not retyped.** Copy the CLI's lines. The one block the pinned base cannot observe is `wire`
   (§6).

## 6. Record a receipt

One JSON document per worker, saved next to this plan:

| Field | Where it comes from |
| --- | --- |
| `worker.home` | `printf %s "${NOTRECODE_CACHE_DIR:-$HOME}" \| sha256sum` → `sha256:<first 32 hex>`; the path itself is never recorded |
| `worker.signer` | the name and `publicKey` `keygen --write` printed (the public half only) |
| `worker.localEntries` | `find "$HOME/.cache/notrecode/task-cache" -name '*.json' \| wc -l` before the run |
| `base.sha` | the 40-hex commit both workers checked out |
| `base.toolchain` | `node --version`, `node -p "process.platform + '-' + process.arch"`, and the cache's own lockfile digest (`cache.ts`'s `toolchain`) |
| `remote` | the coordinators this worker's client knew (its `NOTRECODE_CACHE_URLS` list, in order) and the team, plus the credential class this worker held (`read-write`, `read`, `none`) |
| `wire` | the coordinator's request log for that worker's window (R2 `wrangler tail`, or the `notre serve` request log): GET/HEAD answered, hits, misses, refused reads, PUTs. S5's launcher counts these itself; until then they are the one block an operator copies |
| `gates` | one row per gate the recipe printed: `task`, its `key`, `ok`, the signer named after `from` in `detail` as `hit`, and the process's own `exit` |
| `unit` | the CLI's `vitest` line verbatim (`files`, `hits`, `ran`, `failed`, `stored`, `notes`) plus the process exit code |

Then:

```bash
node tooling/cache/worker-receipts.ts receipts/vibe-linux-a.json receipts/vibe-linux-b.json --sha <full 40-hex sha>
```

Exit 0 means the pair is evidence. Exit 1 prints one line per problem with the step that fixes it; exit 8 means the file is
unreadable or not a receipt. What it refuses:

- two receipts from one home, one signer, or a consumer whose local store was not empty (a local read, not a shared one);
- two commits, two toolchains or no coordinator the two workers both list, or a pair that is not the commit passed in `--sha`;
- a hit while the wire answered only misses, a hit naming the reader's own signer, a hit beside a refused read, or a
  receipt that read under `none`;
- a gate row at a nonzero exit, a unit run at a nonzero exit, a failed unit file, an empty unit project, a PUT under a
  read-only credential;
- **an unhandled error in `unit.notes` even at exit 0**: the pinned CLI reports it there and stores nothing from that run,
  so its hit counts would mean nothing.

## 7. Rotation and revocation

- **Revoke** by removing the key from the trust list of every machine that reads its passes. A reader in `signed` trust
  stops counting that key's entries at once, on that machine only, without touching the stored entries. Delete the 0600 key
  file on the worker afterwards; nothing it signed counts any more.
- **Rotate** is revoke plus enrol on every machine, with the new `keygen --replace` on the worker first. A worker
  must not run between the two states: its new key is not yet trusted, so it earns passes nobody accepts.
- **A lost worker** is revoked the same way; its local store is disposable, and its signed entries simply stop counting.
- **A leaked token** is rotated on the coordinator (`wrangler secret put` again, or `notre secrets set` + `notre serve`
  restart). Tokens only gate transport: a writer with a valid token still cannot plant a pass, because a pass counts only
  when an enrolled key signed it.

## 8. Cold-run recovery, credential faults, and what is not proven here

**Cold run.** Delete the consumer's local store (`rm -rf "$HOME/.cache/notrecode/task-cache"`) — never the signer file —
and rerun the recipe: every lookup misses, the coordinator still serves the passes A earned, and the run records what it
had to run itself. If the coordinator is unreachable or the read credential is wrong, `openCache` still returns a context
and every lookup falls back cold: gates rerun, nothing is claimed as a hit. That is the designed failure, and the checker
refuses a receipt that reports a hit beside a refused read.

**What is not proven here.** This worktree (`ga1-git`) has one host, no second enrolled worker account and no
coordinator URL or token, so the live two-worker lane was **not** run. There is no real pair of receipts to save: the
checker refuses one home, which is the honest answer. What was run on this host, and is real:

```
$ NOTRECODE_CACHE_DIR=/tmp/wr/cache2 node tooling/cache/main.ts keygen --name vibe-linux-a --write
{"name":"vibe-linux-a","publicKey":"M6LzjwwErC3FjWoBh0thwOwTyvP+CIPKOuwyW2N3Flg=","file":"/tmp/wr/cache2/signer.json"}
$ stat -c '%a %n' signer.json
600 /tmp/wr/cache2/signer.json
$ ~/run-gate.sh <sha> fmt
{"name":"fmt","ok":true,"millis":343,"detail":""}
$ find /tmp/wr/cache2 -name '*.json' ! -name signer.json
.../95/954b656c….json  → {"key":"954b656c…","task":"gate fmt","ok":true,"signer":"vibe-linux-a"}  (88-char signature)
```

So the pinned-base recipe earns a signed pass through the land's own key and store on one host; the cross-host claim and
the wire counters need the second account and the coordinator. To finish it: enrol a second worker key (§3), point both
at one disposable coordinator, and record a receipt pair for one commit; a one-host rehearsal is labelled a rehearsal and
never quoted as a two-host proof.

## 8b. Live rollout and measurement (2026-12-04)

Coordinator: the R2 Worker `notrecode-cache` (`deploy/wrangler.cache.deploy.jsonc`, bucket `notrecode-cache`, both tokens
as Worker secrets piped through stdin; the owner's copy sits in a 0600 `~/.config/notrecode/cache-coordinator.env` on
mac-1). Enrolled: `mac-1` (M4, this Mac) and a test host (M1 Pro), both darwin-arm64, Node 24.11.1, the same
`node_modules/.pnpm/lock.yaml` digest. Same commit, clean git checkout on each, `regen: true` gate list.

| Run | Machine | Result |
| --- | --- | --- |
| static gates cold (typecheck:all 6.5 s, lint 16.2 s, fmt 0.9 s, regen 11.0 s, map 4.0 s, features 0.4 s, obvious 7.8 s) | a test host | 7/7 green, **54 s** wall, 7 signed passes written to R2 |
| same gates warm, empty local store | mac-1 | 7/7 `cached … from a test host`, **3 s** wall |
| `cache vitest --project unit --trust signed` cold | a test host | 1659 files, **990 s**, 1491 stored, 10 failed, 153 "imports a file git does not track or the graph lost it" |
| same, warm, empty `NOTRECODE_CACHE_DIR` (same host: the cross-host path is the static row above) | a test host | 1491 hits, 168 ran, **41 s** |

Verdict: the lane works across two machines and a hit is ~0.3 s per gate. It does **not** save minutes on a normal
landing: a land gates a freshly rebased tree no trusted writer has gated before (agents never write, §9.1), so the first
attempt is always cold. It pays only on a re-land of the same tree (a later gate or a test flake failed): ~50 s of static
gates on M1 Pro today through the existing env opt-in (`NOTRECODE_CACHE_URL` set, `--no-cache` to skip). Wiring the land's
`tests` gate through the unit cache is not done: it would only speed those retries. a fleet host was not enrolled: platform
is in every key, so a linux pass never serves the darwin lander. Not recorded: the §6 receipt pair (no `wrangler tail`
during the runs, so no `wire` block).

## 9. Traps

1. **No writes from untrusted work.** PR checkouts, agent subprocesses, arbitrary snapshots and unreviewed checkouts never
   write the shared store: a signature proves who wrote, not that the bytes are worth serving.
2. **No secrets in anything shared.** No seed, bearer value or owner token in argv, in this plan, in a receipt, or in a
   remote task's environment. The launcher holds them (a 0600 file the worker owns); a receipt names the credential
   *class*, never its value, and the home as a hash, never a path.
3. **A disposable coordinator, or an explicitly provisioned one.** Do not mutate a live server to try this.
4. **One host is not two hosts.** A fixture or a rehearsal on one machine proves the code path, never the lane.
5. **Do not edit `tooling/cache/worker.ts` or expect it at this base.** S5 is absent; when it lands, this plan's launcher
   block is what it replaces.
6. **No budget or cap moved to make a receipt pass.** A refused receipt is a finding about the lane, not about the checker.

## 10. Rollback

Point the workers at no coordinator (`unset NOTRECODE_CACHE_URL`) — every gate reruns, nothing is shared, nothing is lost.
Remove both keys from every trust list to revoke them. The stores hold only signed verdicts and log tails, so deleting one
costs the next run its hits and nothing else.

## Files

- `tooling/cache/worker-receipts.ts` — the receipt contract and the checker (`checkReceipts`, the `worker-receipts` CLI).
- `tooling/cache/test/worker-receipts.test.ts` — one passing pair and the failing cases above; red before the verifier
  existed (`Cannot find module '../worker-receipts.ts'`), green after, and red again with the distinct-home rule disabled.
- `plans/work/cache-worker-rollout.md` — this plan.
- Read, never edited: `tooling/land/cache.ts` (`openCache`/`passFor`/`recordPass`), `tooling/land/gates.ts`
  (`gateList`/`runGate`), `tooling/cache/{main,cache,store,keys,inputs}.ts`, `packages/runtime/src/cache-mount.ts`,
  `tooling/land/test/cache-remote.system.test.ts`, `plugins/cache/test/cache-route.system.test.ts`.

## Left after the local trust list

- [ ] About 170 files outside the trust list still name real fleet machines (research notes, quarantine, bench READMEs, tests). Replace them with neutral names or read them from local config; never write the names back into a file, mail or commit. Starts from `rg -l` over the repository. ask:wx4hx3xh ^k7m2q4ws
