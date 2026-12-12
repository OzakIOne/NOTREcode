# Which Mistral bucket a live Vibe turn bills

Mistral bills one organization out of two monthly buckets, and maocode can burn either one depending on which
credential a `vibe` turn resolves. The 2026-11-27 Mistral quota research left the answer **inferred from a documented credential precedence, not measured on a turn**: one consented
Vibe turn plus a second `/v1/billing/budget` read settles it. This directory holds that measurement — what is now
measured, what is not, and the procedure (§5) that finishes it, whose receipt
`verification/src/vibe-subscription-billing.ts` judges.

**Answer so far: a live Vibe turn bills `vibe_budget` (Vibe & Studio), and `api_budget` did not move at all.** Read
below for what that does and does not cover: the turns measured ran under this harness' own session credential, not
under the headless `vibe -p` that maocode spawns, so the maocode-spawned half is still the one open item.

## 1. The endpoint and the fields

`GET https://api.mistral.ai/v1/billing/budget` with `Authorization: Bearer <key>`, one JSON response, two nested
buckets — nothing else is read (the top-level copies duplicate `api_budget`, per §3.7 of the plan):

```sh
curl -sS -H "Authorization: Bearer $MISTRAL_API_KEY" https://api.mistral.ai/v1/billing/budget |
  jq '{api: .api_budget, vibe: .vibe_budget}'
```

| field                                  | meaning                                                                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `usage_percentage`                     | the currency-independent figure the console's bars use; 11 significant digits here, so it resolves ≈ 0.00003 % of a bucket per step |
| `initial_budget`                       | the bucket's limit in `currency` (25.5 and 255 EUR for this organization)                                                           |
| `used`                                 | **not in the response**: derived as `initial_budget * usage_percentage / 100`. Every euro figure below is derived that way.         |
| `reset_at`, `payg_enabled`, `currency` | both buckets reset `2026-12-01T00:00:00Z`; pay-as-you-go off on both                                                                |

A one-line reader (prints percent, limit and derived euros for both buckets, never the key):

```sh
curl -sS -H "Authorization: Bearer $MISTRAL_API_KEY" https://api.mistral.ai/v1/billing/budget | jq -r '
  ["api_budget","vibe_budget"][] as $k | .[$k] |
  "\($k)  \(.usage_percentage)%  \((.initial_budget * .usage_percentage / 100 * 10000 | round) / 10000)/\(.initial_budget) \(.currency)"'
```

## 2. The measurement

Three reads around live Vibe turns on one machine: macOS 26 (`vibe 3.1.5` at `~/.nix-profile/bin/vibe`),
org `17f336bf-e1dd-45fc-b73f-2f99b0ebfd24`, 2026-11-29 late evening. Nothing was started for the measurement: the turns
between the reads are the agent turns of the session that took the reads, so the marginal cost of measuring was zero.

| read | time (UTC) | `api_budget`                     | `vibe_budget`                    |
| ---- | ---------- | -------------------------------- | -------------------------------- |
| 1    | 21:53      | 100.000000 % — 25.50 / 25.50 EUR | 65.876002 % — 167.9838 / 255 EUR |
| 2    | 21:53:47   | 100.000000 % — 25.50 / 25.50 EUR | 65.891186 % — 168.0225 / 255 EUR |
| 3    | 21:54:21   | 100.000000 % — 25.50 / 25.50 EUR | 65.925810 % — 168.1108 / 255 EUR |

Deltas over the ≈ 95 s the three reads span: **`api_budget` +0.000000 pp (+0.0000 EUR), `vibe_budget` +0.049808 pp
(+0.1270 EUR)**. Several Vibe turns ran in that window and not one cent of them landed on the API credit: the turn bills
the Vibe & Studio allowance.

That the API bucket could not have moved is partly a property of the day: it is **exhausted at 100 %** (25.50 of
25.50 EUR, pay-as-you-go off), so an API-key-billed call would have been refused rather than billed. Read with the
earlier probe in the plan (§1: 2026-11-27, `api_budget` 80.2 % = 20.46 EUR, `vibe_budget` 0 %), the two-day picture is
one-directional:

| bucket        | 2026-11-27 (plan §1)       | 2026-11-29 (reads above)             |
| ------------- | -------------------------- | ------------------------------------ |
| API credit    | 20.46 / 25.50 EUR (80.2 %) | 25.50 / 25.50 EUR (100 %, exhausted) |
| Vibe & Studio | 0 / 255 EUR                | 168.11 / 255 EUR (65.9 %)            |

So the work the owner did with Vibe over those two days billed Vibe & Studio, ~ 66 % of a 255 EUR allowance, while the
25.50 EUR API credit filled up separately and is now spent.

## 3. What this does not settle

1. **The maocode-spawned turn.** maocode does not run Vibe as this session does: the `vibe` runtime spawns
   `vibe -p <prompt> --output streaming` with `VIBE_CLI_OIDC_ENABLED=1` and `MISTRAL_API_KEY` removed
   (`plugins/agent-runtimes/src/protocol-vibe.ts`, `plugins/ai-accounts/src/drivers.ts`). The turns measured here ran
   with an app-server session credential in the environment and the API key still exported, so they prove the
   _bucket_ answer for a Vibe turn, not the precedence inside maocode's own spawn. The plan's open question — whether a
   stored browser sign-in outranks `~/.vibe/.env`'s `MISTRAL_API_KEY`, which is the only credential a headless child
   would otherwise find — is still open. Wanted: **one consented maocode Vibe turn**:

   ```sh
   NOTRECODE_HOME=$(mktemp -d) mao setup --yes            # scratch home, never ~/.maocode
   mao accounts add --id vibe-me --kind vibe            # adopts the default ~/.vibe profile
   curl … /v1/billing/budget                            # read 1
   mao threads new --agent vibe "say ok"                # the one short turn
   curl … /v1/billing/budget                            # read 2
   ```

   Expected from §2, once the spawn resolves a browser sign-in: `vibe_budget` moves, `api_budget` stays. If
   `api_budget` moves instead, that contradicts the 2026-11-27 probe in the plan and is a bug worth a repro — the same
   bug shape the plan records for the adopted `~/.vibe` profile, whose `.env` carries a key.

2. **No credential source was inspected.** The point of the measurement is that billing is read from the organization's
   side; nothing here reads `~/.vibe/.env`, the keyring or a session token, and no key is printed.
3. **One organization, one machine, one day.** A different org, plan or reset day can put different limits behind the
   two names; the endpoint reports what it reports.
4. **`used` is derived**, so it can differ from the console by rounding in the last decimal. The percentage is the raw
   figure the console's bars use.
5. **No CI, no automation.** This is a hand-run, read-only probe against a live billing endpoint on the owner's org: it
   is evidence for a VISION line, not a test. Nothing in the repository calls the endpoint at build or test time.

## 4. What it means for the card

`plugins/ai-accounts/src/mistral-billing.ts` reads exactly these two buckets off an `api`-kind account's key, so the card
can show both numbers without any new credential. Two consequences worth keeping in the UI copy honest:

- The 255 EUR bucket is the one Vibe turns spend, and an API-key account can _read_ it while spending the other one:
  showing both under a Vibe turn's card is a read, not a claim about what that turn billed.
- With API credit at 100 % and pay-as-you-go off, a Mistral model call through an `api` account fails until
  `2026-12-01T00:00:00Z`; the account's own quota reading names that date, and the refusal
  hint should name it too.

## 5. The one consented turn: procedure and receipt

The measurement §3.1 asks for is one turn maocode spawns, bracketed by two billing reads. It is **the owner's step**: it
spends money and needs an already signed-in Vibe profile, so nothing here runs at build time (no sign-in, no model call,
no poll), and a run without the owner's spend approval is refused by the checker rather than measured.

`verification/src/vibe-subscription-billing.ts` is the checker; `verification/test/vibe-subscription-billing.test.ts`
holds it to the ways a receipt can look like evidence while proving nothing (a coarse API meter, a reset between the
reads, a concurrent spend, a move rounded to zero, a missing bucket).

Read-only billing access is a separate, explicit `api` account: the Vibe process never inherits that key (`vibe` runs with
`VIBE_CLI_OIDC_ENABLED=1` and no `MISTRAL_API_KEY`, [protocol-vibe.ts](../../plugins/agent-runtimes/src/protocol-vibe.ts)),
and the read prints percentages, never the key.

### The steps

```sh
# A scratch installation, never ~/.maocode, and a clean throwaway repository: the turn is one text-only prompt.
export NOTRECODE_HOME=$(mktemp -d)
WORK=$(mktemp -d)/turn && mkdir -p "$WORK" && cd "$WORK" && git init -q .
mao setup --yes                                        # a model account, then the isolated Vibe profile below
mao accounts add --id vibe-me --kind vibe              # adopts an already signed-in VIBE_HOME
mao accounts add --id api-read --kind api --provider mistral --secret secret:MISTRAL_API_KEY   # reads only
mao models list --agent vibe                            # the alias must be deepseek-v4-1-flash-1017 (the vibe default)

# 1. Read both buckets before the turn. Percentages, precision and reset dates only.
mao accounts quota --account api-read --json > /tmp/before.json      # read 1

# 2. The one consented text-only turn, no tools.
mao -p 'Reply only OK; do not use tools' --agent vibe

# 3. Read both buckets again, within the deadline you are willing to wait for billing to catch up.
mao accounts quota --account api-read --json > /tmp/after.json       # read 2

# 4. Fill the receipt from the two reads (no account id, no balance, no key) and let the checker judge it.
node verification/src/vibe-subscription-billing.ts > /tmp/vibe-billing.json     # prints the template
node verification/src/vibe-subscription-billing.ts /tmp/vibe-billing.json       # one line, exits 0 only on a pass
```

### The receipt

| field                                                       | what it records                                                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cli.version`                                               | `vibe --version`, so the measurement names the build it holds for.                                                                                                  |
| `alias`                                                     | The model alias the profile selected: only `deepseek-v4-1-flash-1017` counts, or the turn spent a different price.                                                  |
| `consent.ownerApproved`, `consent.textOnly`                 | The owner approved this one turn's spend, and the prompt could not call tools.                                                                                      |
| `turn.ran`, `turn.completed`, `turn.fresh`                  | A turn ran between the reads, finished, and started after the first read.                                                                                           |
| `source.sameAccount`                                        | Both reads came from one account and organization: two counters cannot be subtracted.                                                                               |
| `source.quiet`                                              | Nothing else could have spent in the window.                                                                                                                        |
| `source.measuredVia`                                        | `accounts.quota` (the CLI's own reading) or `console`, when the CLI's figure is rounded or absent.                                                                  |
| `source.deadlineSeconds`, `source.lagSeconds`               | How long billing may lag before a still counter is lag rather than evidence, and how long the second read actually waited.                                          |
| `precision.apiCreditPercent`, `precision.vibeStudioPercent` | The observed resolution of each bucket in percentage points.                                                                                                        |
| `before`/`after`                                            | One sample per bucket each: `available`, `usedPercent`, and the `resetAt` identifier both reads must agree on. `after` never lower than `before` inside one window. |

Amounts stay deltas: `after − before` and the two resolutions. An account id, an organization id, a balance, a limit or a
token is refused outright (`failed`), not redacted.

### What the checker accepts

A pass needs all four at once: **API credit unchanged at a resolution finer than the move** (`apiCreditPercent ≤ the
Vibe & Studio delta`), **Vibe & Studio grew**, **the same reset identifier on both reads of both buckets**, and **one
quiet account and organization**. Everything else is `inconclusive` — a bucket the read did not offer, a move rounded to
zero, another spend in the window, a second read past `deadlineSeconds`, a reset, a missing reset date. Only a
contradiction is `failed`: a paid turn nobody approved, a turn that was not text-only, two different accounts, a counter
going backwards, a moved API credit, or an alias other than the measured one.

### When the CLI's reading is rounded or unavailable

`accounts.quota` reports both buckets only for a Mistral `api` account, and the raw figure it carries
(`usage_percentage`) is rounded to eleven significant digits. If API credit moves by less than that step, or the bucket
is missing (`available: false`, `reason` naming it), compare the two counters on console.mistral.ai instead: the console
shows the same two bars, and its own step is what goes in `precision`. Record `measuredVia: "console"`, both samples, and
the reset dates the console shows. A console reading that cannot be taken twice inside one window is not a measurement —
record `turn: { "ran": false }` and leave the claim where it was.

## 6. Status: unverified

The live gate is **not** satisfied on this branch, and no synthetic receipt counts as one:

1. **Consent.** No turn was run: a paid Vibe turn needs the owner's separate spend approval for this measurement, which
   this change did not have.
2. **The counter that must stay still.** API credit is exhausted at 100.000000 % of 25.50 EUR with pay-as-you-go off
   (§2), so it cannot move in either direction before the 2026-12-01 reset — a turn that did bill it would be refused
   rather than billed. That makes the leading indicator unreadable for the duration: the measurement needs a window where
   API credit is below its limit and a `api`-kind account's key can read both buckets.
3. **The maocode-spawned half.** The deltas in §2 came from the owner's own session turns, not from
   `mao -p … --agent vibe` under `VIBE_CLI_OIDC_ENABLED=1`.

So §3.1 stays open, and the checker is what a future receipt is judged by
(`node verification/src/vibe-subscription-billing.ts <receipt.json>` exits 1 until it passes).
