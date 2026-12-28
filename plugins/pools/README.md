# @notrecode/pools

Compute and model capacity pools across installations: members offer capacity, a lease bounds what one member may take
from one offer, the call runs on the owner's machine, and the owner signs a receipt of what it measured. A per-member
ledger of given and taken units, with a reciprocity guard, keeps the exchange fair. A pool shares a machine always or
only while it is idle, and the owner's own work preempts a lease. Covers gaps R1 (Lease, Receipt),
R2 (compute pools), R3 (model capacity pools), R6 (measured vs estimated in receipts), R7 (receipts, reciprocity), R10
(lease slot) and P-6 of [plans/14-gap-audit.md](../../plans/14-gap-audit.md); plan: [plans/06-resources.md](../../plans/06-resources.md).

Recorded CLI session: [`plugins/pools/artifacts/pools-session.txt`](../../plugins/pools/artifacts/pools-session.txt).

## Operations

Every operation except `pools.execute` and `pools.rank` is an agent tool and an MCP tool (`exposeTools`, with render
specs), a generated `notre pools …` command and a web palette action. Every operation taking `pool` accepts the local id
or the pool's resource id `notre://<coordinator key>/pool/<id>`; on a member's installation the call is forwarded to the
coordinator through federation's `peers.call` and the answer comes back unchanged.

| Operation                                         | Kind     | What                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pools.create { id, policy?, share?, … }`         | mutation | A pool on this installation (its coordinator); the caller becomes its owner and first member. With federation it creates the coordinator's participant (`pools`). `policy` is `cheapest` (default), `least-loaded`, `owner-first` or `fair-share`; `share` is `always` (default) or `idle`. |
| `pools.invite { pool, grantee }`                  | mutation | Owner only: a federation invitation (capability over the pool resource for the pool operations) for a peer's `did:key`.                                                                                                                                                                     |
| `pools.join { pool }`                             | mutation | Local id, or a peer's resource id after `capabilities.accept`.                                                                                                                                                                                                                              |
| `pools.leave { pool, confirm: true }`             | mutation | Withdraws the caller's offers, releases its leases; the ledger keeps the history.                                                                                                                                                                                                           |
| `pools.list`                                      | query    | Pools coordinated here (with members) and pools joined elsewhere.                                                                                                                                                                                                                           |
| `pools.offer { pool, offer }`                     | mutation | `Compute { labels, slots }` or `Model { provider, model, account?, billing, quota? }`, `concurrency` (the semaphore; 1 for a model), `price`, `acceptTermsRisk`.                                                                                                                            |
| `pools.withdraw { pool, offer, confirm: true }`   | mutation | No new lease picks it; running leases finish.                                                                                                                                                                                                                                               |
| `pools.offers { pool }`                           | query    | Offers with load (`active/concurrency`).                                                                                                                                                                                                                                                    |
| `pools.lease { pool, need, ttlMs?, limits?, … }`  | mutation | Picks an open offer that serves the need and has a free slot by the pool's policy (`pools.rank`), caps it by reciprocity, signs it with the coordinator's key.                                                                                                                              |
| `pools.leases { pool, holder? }`, `pools.release` | q / m    | Leases with what each used; end one early.                                                                                                                                                                                                                                                  |
| `pools.use { pool, lease, use }`                  | mutation | `Model { request }` (`models.invoke` on the owner, account pinned) or `Command { command }` (`fleet.run` on the owner). Returns the result, the signed receipt, the lease.                                                                                                                  |
| `pools.receipts { pool, lease? }`, `pools.ledger` | query    | Signed receipts (verified flag); given / taken / balance / allowance per member.                                                                                                                                                                                                            |
| `pools.execute` (internal)                        | mutation | Coordinator → owner hop of `pools.use`; checks the lease signature, runs, signs the receipt.                                                                                                                                                                                                |
| `pools.rank` (internal, matched by policy name)   | query    | `cheapest`, `least-loaded`, `owner-first`, `fair-share`; another plugin adds a policy with one matched `impl`.                                                                                                                                                                              |

Config: `plugins.builtin.pools` — off by default (nothing is shared until someone asks: axiom 4); `notre plugins enable
pools`. `config.rates` (`token` 1, `slotSecond` 1000), `config.boundedOperations` (`models.invoke`, `fleet.run`),
`config.maxLeaseMs` (1 h), `config.grantTtlMs` (30 days), `config.idle.threshold` (setting `pools.idle.threshold`, 1: the load per core, and the
owner's own runs, an `idle` pool stays below).

## How it works

1. **One coordinator per pool, the single writer.** Members, offers, leases, receipts and the ledger live in the
   coordinator's SQLite (`pools`, `pool_members`, `pool_offers`, `pool_leases`, `pool_receipts`). A member's
   installation keeps only `pool_remotes` (the pools it joined), its own offers (with the account id) and its own count of
   what it ran per lease (`pool_owner_usage`).
2. **Across installations through federation's seam, not a second protocol.** Pool operations are on federation's peer
   allowlist (`allowPeerOperations`, resource kind `pool`, field `pool`); `pools.execute` under kind `pool-offer`, field
   `offer`. A member offering to a remote pool mints `notre://<member>/pool-offer/<id>`, grants the coordinator's
   participant `pools.execute` on it and hands the invitation over with the offer; the coordinator accepts it. A use then
   travels holder → coordinator (`pools.use`) → owner (`pools.execute`, as the coordinator's participant), and only the
   result and the receipt travel back. Credentials never move: the owner's account id is stripped from the coordinator's
   copy, the call uses the owner's `models.invoke` / ai-accounts routing, and subscriptions stay behind official CLIs.
3. **Signed leases and receipts.** The coordinator signs each lease grant with its installation `did:key`; the owner
   refuses a lease whose signature does not verify against the pool resource's owner key (a copied or edited lease). The
   owner signs each receipt (`giver`, `taker`, tokens, cost, slot time, units, `measuredBy`, `measured`); the coordinator
   verifies it (signer = the offer's installation, matching lease, giver and taker) and only verified receipts count.
4. **Measured, not guessed.** While a use runs, the lease slot is set; a `finalize` on `usage.record` sends each record
   the model call wrote to the slot, so the receipt says `measuredBy: usage.record`. Without the usage plugin it falls
   back to the `Finish` part (`finish`); a command's slot time is `fleet.run`'s duration (`fleet.run`). `measured: false`
   marks provider estimates (R6).
5. **Normalized units.** `units = ceil((tokens × rates.token + slotSeconds × rates.slotSecond) × price)`, so a token and
   a CPU-second share one ledger. Using your own offer counts as neither given nor taken.
6. **Usage beyond a lease is refused.** Before a use: the lease must be active and unexpired (expiry is a time
   comparison, applied lazily, so `TestClock` drives it), under its `calls` and `units` limits, and a model call's
   estimate (prompt chars / 4 + `maxOutputTokens`) must fit what is left. The owner checks again against its own count.
   An offer's `quota` limits refuse a call once the account's recorded plan window (ai-accounts, no CLI run) passes them.
7. **Reciprocity is an admit guard** (`pools/reciprocity` on `pools.lease`): a member may take `k × given + grace` units;
   a lease is capped at that allowance. Replace or remove it like any contribution.
8. **The lease slot (R10) is Effect context, not a kernel field.** `CurrentLease` (`@notrecode/pools/lease-context`) is a
   `Context.Reference`; `withLease(slot)` sets it. An `admit` on every bounded operation (`models.invoke`, `fleet.run` by
   default) refuses a call made under an ended or spent lease and costs one context lookup when no lease is set. Any
   plugin can read the slot to attribute work. It does not cross a process on its own: `pools.execute` carries the signed
   lease in its input and the owner restores the slot there.
9. **Terms risk is surfaced, not hidden.** A `billing: subscription` offer needs `acceptTermsRisk: true` (no default) and
   carries a `warning`; an API-billed offer naming an ai-accounts subscription account is refused.
10. **Idle-only sharing and owner preemption.** A pool's `share` decides when the owner's machine may lend: `always`
    (the default) whenever a slot is free, `idle` only while the machine's load per core and the owner's own active runs
    are both below `pools.idle.threshold`. `pools.lease` asks `IdleSharing.block` before it issues, so an `idle` pool answers
    `owner-running` or `busy` with the way back instead of queueing a lease behind the owner. An owner run starting on the
    machine then preempts: every active lease of an `idle` pool ends (`IdleSharing.preempt`), each with a `preempted` receipt
    that charges nothing and a notice to its holder naming the requeue. The reading comes through the `HostReadings`
    context service — the installation's load average and the runs plugin's active runs for the owner — so a test
    provides a fake reading and an `always` pool never asks the machine at all.

## Design decisions

1. **A coordinator, not a replicated ledger.** One writer per pool keeps leases and the semaphore exact without
   consensus; peers reach it through federation's owner-keyed resources. A pool can move later the way a thread does.
2. **Receipts signed by the party that ran the work.** The owner is the one who can measure; the coordinator verifies and
   refuses to count what does not verify. The taker does not co-sign yet (Open 3).
3. **Lease slot in Effect context.** [The kernel's scope](../../packages/kernel/README.md#what-the-kernel-does-not-do) keeps the kernel
   domain-neutral; a `Context.Reference` gives every in-process call the slot with no kernel change. Cross-process
   propagation is explicit (in the input), which is also where a signature can protect it.
4. **Policies and reciprocity are contributions.** `pools.rank` is matched by name like `accounts.rank`; reciprocity is a
   named admit guard (mechanism over policy). `fair-share` is read, not stored: `pools.lease` hands `pools.rank` the
   `given` column of the pool's ledger (the same read reciprocity caps a lease with), so the member who has given the
   fewest units lends next and no one carries the pool; equal `given` falls back to load, then price, then offer id.
5. **Off by default.** Pools shares nothing and costs nothing until enabled.

## Tests

`pnpm exec vitest run plugins/pools`

## Open

1. Compute use runs `fleet.run` on the owner and charges its duration as one slot; labels are matched against the offer,
   not against `fleet.workers` (worker labels come with w-provision's compute providers).
2. Model calls through a lease are unary (`pools.use` collects the stream on the owner). Streaming back needs
   `peers.watch` and a stream operation.
3. Receipts are signed by the owner only; the taker does not countersign, so a dishonest owner could over-report. The
   coordinator bounds it by the lease limits.
4. Leases count per use after the fact: N concurrent uses of one lease can each pass the check (the estimate bounds one).
5. No recurring allowances (per week), percentage grants or credits markets yet; reciprocity is the one built-in policy.
6. The web UI has no dedicated pools view; the palette runs the exposed operations with their render specs.
